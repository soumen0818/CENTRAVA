// Webhook endpoint management (P6-T01, webhooks.md). The signing secret is made here, returned once
// and stored only sealed (envelope encryption bound to the endpoint, @centrava/core/webhooks); the
// API's database role cannot read the ciphertext back, so no route can ever return it again. Each
// change is written together with its audit entry, in one tenant transaction.
import { newUuid, parsePublicId, toPublicId, type Uuid } from "@centrava/core";
import {
  checkWebhookTarget,
  DEFAULT_WEBHOOK_TARGET_POLICY,
  DEVELOPMENT_WEBHOOK_TARGET_POLICY,
  generateWebhookSecret,
  type HostResolver,
  MAX_WEBHOOK_URL_LENGTH,
  type SecretBox,
  type WebhookTargetProblem,
} from "@centrava/core/webhooks";
import {
  type AppDatabase,
  archiveWebhookEndpoint,
  countLiveWebhookEndpoints,
  findWebhookEndpoint,
  insertWebhookEndpoint,
  insertWebhookPing,
  listWebhookEndpoints,
  lockWebhookEndpointCreation,
  OUTBOX_API_VERSION,
  rotateWebhookEndpointSecret,
  type Tx,
  updateWebhookEndpoint,
  type WebhookEndpointChanges,
  type WebhookEndpointRecord,
} from "@centrava/db";
import {
  type createWebhookEndpoint,
  DEFAULT_PAGE_SIZE,
  type EVENT_TYPES,
  type getWebhookEndpoint,
  type listWebhookEndpoints as listRoute,
  MAX_SECRET_OVERLAP_HOURS,
  MAX_WEBHOOK_ENDPOINTS,
  type RouteInput,
  type RouteOutput,
  type rotateWebhookEndpointSecret as rotateRoute,
  type testWebhookEndpoint,
  type updateWebhookEndpoint as updateRoute,
} from "@centrava/schemas";
import { Inject, Injectable } from "@nestjs/common";
import { AuditService, type RequestOrigin } from "../audit/audit.service.js";
import type { Principal } from "../auth/principal.js";
import { API_ENV, type ApiEnv } from "../config/env.js";
import { APP_DATABASE } from "../database/database.module.js";
import { ApiError } from "../http/api-error.js";

export const WEBHOOK_SECRET_BOX = Symbol("centrava:webhook-secret-box");
export const WEBHOOK_HOST_RESOLVER = Symbol("centrava:webhook-host-resolver");

/** A person is waiting: give up on a slow DNS answer sooner than the worker does. */
const URL_CHECK_TIMEOUT_MS = 5_000;

type EventType = (typeof EVENT_TYPES)[number];
type WebhookEndpoint = RouteOutput<typeof getWebhookEndpoint>;
type WebhookEndpointWithSecret = RouteOutput<typeof createWebhookEndpoint>;

export function toWebhookEndpointResponse(endpoint: WebhookEndpointRecord, now = new Date()): WebhookEndpoint {
  const overlap = endpoint.previousSecretExpiresAt;
  return {
    id: toPublicId("we", endpoint.id as Uuid),
    object: "webhook_endpoint",
    environment: endpoint.environment,
    url: endpoint.url,
    description: endpoint.description,
    event_types: endpoint.eventTypes as EventType[],
    status: endpoint.status,
    // A finished overlap is cleared by housekeeping (P6-T07); until then it is simply over.
    previous_secret_expires_at: overlap !== null && overlap > now ? overlap.toISOString() : null,
    created_at: endpoint.createdAt.toISOString(),
    updated_at: endpoint.updatedAt.toISOString(),
  };
}

const PROBLEM_DETAILS: Record<WebhookTargetProblem, string> = {
  invalid_url: "The URL could not be read. Send an absolute URL such as https://merchant.example/webhooks.",
  url_too_long: `The URL is longer than ${MAX_WEBHOOK_URL_LENGTH} characters.`,
  scheme_not_allowed: "Webhook URLs must start with https://.",
  credentials_not_allowed: "The URL must not contain a user name or password.",
  port_not_allowed: "Webhook URLs may use port 443 (the https default) or 8443 only.",
  host_not_allowed:
    "The host must be a public, fully qualified name: not localhost, a single-label name, or a .local, .internal or .home.arpa name.",
  address_not_allowed:
    "The host is or resolves to an address that is not public (private, loopback, link-local, cloud metadata or similar). Webhooks are sent to public addresses only.",
  dns_failure: "The host name did not resolve. Check it, or retry in a few minutes if its DNS record is new.",
  timeout: "Resolving the host name took too long. Retry in a moment.",
};

function actorId(principal: Principal): string {
  return principal.actor.type === "user" ? principal.actor.userId : principal.actor.apiKeyId;
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value) => b.includes(value));
}

/** An empty description is no description. */
function normaliseDescription(value: string | null | undefined): string | null | undefined {
  return value === "" ? null : value;
}

const notFound = () => new ApiError("resource_not_found", "No webhook endpoint with this ID.");
const archived = () =>
  new ApiError(
    "webhook_endpoint_archived",
    "This webhook endpoint was deleted and can no longer be changed. Create a new endpoint instead.",
  );

@Injectable()
export class WebhookEndpointsService {
  constructor(
    @Inject(APP_DATABASE) private readonly database: AppDatabase,
    @Inject(API_ENV) private readonly env: ApiEnv,
    @Inject(WEBHOOK_SECRET_BOX) private readonly secretBox: SecretBox,
    @Inject(WEBHOOK_HOST_RESOLVER) private readonly resolver: HostResolver,
    private readonly audit: AuditService,
  ) {}

  async create(
    principal: Principal,
    body: RouteInput<typeof createWebhookEndpoint>["body"],
    origin: RequestOrigin,
  ): Promise<WebhookEndpointWithSecret> {
    const url = await this.checkUrl(principal, body.url);
    const id = newUuid();
    const secret = generateWebhookSecret();
    const secretCiphertext = this.secretBox.seal(secret, {
      orgId: principal.orgId,
      environment: principal.environment,
      endpointId: id,
    });
    const eventTypes = body.event_types ?? [];

    const endpoint = await this.database.tenantTx(principal, async (tx) => {
      await lockWebhookEndpointCreation(tx, principal.orgId, principal.environment);
      if ((await countLiveWebhookEndpoints(tx)) >= MAX_WEBHOOK_ENDPOINTS) {
        throw new ApiError(
          "webhook_endpoint_limit_reached",
          `This environment already has ${MAX_WEBHOOK_ENDPOINTS} webhook endpoints. Delete one you no longer use first.`,
        );
      }
      const stored = await insertWebhookEndpoint(tx, {
        id,
        orgId: principal.orgId,
        environment: principal.environment,
        url,
        description: normaliseDescription(body.description) ?? null,
        eventTypes,
        secretCiphertext,
        createdBy: actorId(principal),
      });
      // Never the secret, in any form.
      await this.audit.record(tx, principal, origin, {
        action: "webhook_endpoint.created",
        target: { type: "webhook_endpoint", id },
        metadata: { url, event_types: eventTypes },
      });
      return stored;
    });
    return { ...toWebhookEndpointResponse(endpoint), secret };
  }

  async list(
    principal: Principal,
    query: RouteInput<typeof listRoute>["query"],
  ): Promise<RouteOutput<typeof listRoute>> {
    const startingAfter = query.starting_after === undefined ? undefined : parsePublicId("we", query.starting_after);
    const page = await this.database.tenantTx(principal, (tx) =>
      listWebhookEndpoints(tx, { limit: query.limit ?? DEFAULT_PAGE_SIZE, startingAfter }),
    );
    const now = new Date();
    const data = page.endpoints.map((endpoint) => toWebhookEndpointResponse(endpoint, now));
    return {
      object: "list",
      data,
      has_more: page.hasMore,
      next_cursor: page.hasMore ? (data.at(-1)?.id ?? null) : null,
    };
  }

  async get(principal: Principal, id: string): Promise<WebhookEndpoint> {
    const endpoint = await this.database.tenantTx(principal, (tx) => findWebhookEndpoint(tx, id));
    if (endpoint === undefined) throw notFound();
    return toWebhookEndpointResponse(endpoint);
  }

  async update(
    principal: Principal,
    id: string,
    body: RouteInput<typeof updateRoute>["body"],
    origin: RequestOrigin,
  ): Promise<WebhookEndpoint> {
    // Outside the transaction: DNS can take seconds, and an unknown or archived ID is reported
    // either way below (a URL problem first is fine: it reveals nothing about the endpoint).
    const url = body.url === undefined ? undefined : await this.checkUrl(principal, body.url);
    return this.database.tenantTx(principal, async (tx) => {
      const before = await this.lockChangeable(tx, id);
      const changes: WebhookEndpointChanges = {};
      const audit: Record<string, { from: unknown; to: unknown }> = {};
      if (url !== undefined && url !== before.url) {
        changes.url = url;
        audit["url"] = { from: before.url, to: url };
      }
      const description = normaliseDescription(body.description);
      if (description !== undefined && description !== before.description) {
        changes.description = description;
        audit["description"] = { from: before.description, to: description };
      }
      if (body.event_types !== undefined && !sameSet(body.event_types, before.eventTypes)) {
        changes.eventTypes = body.event_types;
        audit["event_types"] = { from: before.eventTypes, to: body.event_types };
      }
      if (body.status !== undefined && body.status !== before.status) {
        changes.status = body.status;
        audit["status"] = { from: before.status, to: body.status };
      }
      if (Object.keys(changes).length === 0) return toWebhookEndpointResponse(before);

      const after = await updateWebhookEndpoint(tx, id, changes);
      if (after === undefined) throw new Error("locked webhook endpoint vanished");
      await this.audit.record(tx, principal, origin, {
        action: "webhook_endpoint.updated",
        target: { type: "webhook_endpoint", id },
        metadata: { changes: audit },
      });
      return toWebhookEndpointResponse(after);
    });
  }

  async remove(principal: Principal, id: string, origin: RequestOrigin): Promise<WebhookEndpoint> {
    return this.database.tenantTx(principal, async (tx) => {
      const before = await findWebhookEndpoint(tx, id, { lock: true });
      if (before === undefined) throw notFound();
      if (before.status === "archived") return toWebhookEndpointResponse(before);
      const after = await archiveWebhookEndpoint(tx, id);
      if (after === undefined) throw new Error("locked webhook endpoint vanished");
      await this.audit.record(tx, principal, origin, {
        action: "webhook_endpoint.deleted",
        target: { type: "webhook_endpoint", id },
        metadata: { url: before.url, status: before.status },
      });
      return toWebhookEndpointResponse(after);
    });
  }

  async rotateSecret(
    principal: Principal,
    id: string,
    body: RouteInput<typeof rotateRoute>["body"],
    origin: RequestOrigin,
  ): Promise<WebhookEndpointWithSecret> {
    const overlapHours = body?.overlap_hours ?? MAX_SECRET_OVERLAP_HOURS;
    const secret = generateWebhookSecret();
    const secretCiphertext = this.secretBox.seal(secret, {
      orgId: principal.orgId,
      environment: principal.environment,
      endpointId: id,
    });
    const endpoint = await this.database.tenantTx(principal, async (tx) => {
      await this.lockChangeable(tx, id);
      const previousExpiresAt = overlapHours === 0 ? null : new Date(Date.now() + overlapHours * 3_600_000);
      if (!(await rotateWebhookEndpointSecret(tx, id, secretCiphertext, previousExpiresAt))) {
        throw new Error("locked webhook endpoint could not be rotated");
      }
      const after = await findWebhookEndpoint(tx, id);
      if (after === undefined) throw new Error("rotated webhook endpoint vanished");
      await this.audit.record(tx, principal, origin, {
        action: "webhook_endpoint.secret_rotated",
        target: { type: "webhook_endpoint", id },
        metadata: {
          overlap_hours: overlapHours,
          previous_secret_expires_at: previousExpiresAt?.toISOString() ?? null,
        },
      });
      return after;
    });
    return { ...toWebhookEndpointResponse(endpoint), secret };
  }

  async test(principal: Principal, id: string): Promise<RouteOutput<typeof testWebhookEndpoint>> {
    return this.database.tenantTx(principal, async (tx) => {
      const endpoint = await findWebhookEndpoint(tx, id);
      if (endpoint === undefined) throw notFound();
      if (endpoint.status === "archived") throw archived();
      if (endpoint.status !== "enabled") {
        throw new ApiError(
          "webhook_endpoint_disabled",
          "This webhook endpoint is disabled, so it receives nothing, test events included. Enable it first.",
        );
      }
      const object = toWebhookEndpointResponse(endpoint);
      const eventId = newUuid();
      const event = await insertWebhookPing(tx, {
        id: eventId,
        orgId: principal.orgId,
        environment: principal.environment,
        endpointId: endpoint.id,
        apiVersion: OUTBOX_API_VERSION,
        object,
      });
      return {
        id: toPublicId("evt", eventId as Uuid),
        object: "event",
        type: "webhook.ping",
        api_version: OUTBOX_API_VERSION,
        created_at: event.createdAt.toISOString(),
        environment: principal.environment,
        data: { object },
      };
    });
  }

  /** The endpoint, locked for the change; archived endpoints are final. */
  private async lockChangeable(tx: Tx, id: string): Promise<WebhookEndpointRecord> {
    const endpoint = await findWebhookEndpoint(tx, id, { lock: true });
    if (endpoint === undefined) throw notFound();
    if (endpoint.status === "archived") throw archived();
    return endpoint;
  }

  /**
   * The same SSRF rules the worker applies before every delivery, for fast feedback (webhooks.md §6).
   * Returns the URL in its normalised form, the one that was checked and will be called.
   */
  private async checkUrl(principal: Principal, raw: string): Promise<string> {
    const development = this.env.ALLOW_HTTP_WEBHOOKS && principal.environment === "testnet";
    const result = await checkWebhookTarget(raw, {
      policy: development ? DEVELOPMENT_WEBHOOK_TARGET_POLICY : DEFAULT_WEBHOOK_TARGET_POLICY,
      resolver: this.resolver,
      signal: AbortSignal.timeout(URL_CHECK_TIMEOUT_MS),
    });
    if (!result.ok) {
      const detail =
        result.error === "scheme_not_allowed" && development
          ? "Webhook URLs must start with https:// or http://."
          : PROBLEM_DETAILS[result.error];
      throw new ApiError("webhook_url_not_allowed", detail);
    }
    const url = result.value.target.url.href;
    // Normalising can lengthen a URL (an internationalised name becomes punycode).
    if (url.length > MAX_WEBHOOK_URL_LENGTH)
      throw new ApiError("webhook_url_not_allowed", PROBLEM_DETAILS.url_too_long);
    return url;
  }
}
