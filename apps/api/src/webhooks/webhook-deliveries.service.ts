// The webhook delivery log and manual retries (P6-T06, webhooks.md §5). Reads and retries run in
// the principal's tenant transaction; each retry is written together with its audit entry. The
// worker picks a retried delivery up within a second or so (it polls for due deliveries).
//
// The endpoint is read without a lock: the worker records an attempt by locking the delivery and
// then the endpoint (410 auto-disable), and locking in the other order here could deadlock. If the
// endpoint is disabled at the same moment, the queued delivery simply waits until it is enabled.
import { parsePublicId, toPublicId, type Uuid } from "@centrava/core";
import {
  type AppDatabase,
  findWebhookDelivery,
  findWebhookEndpoint,
  listWebhookAttempts,
  listWebhookDeliveries,
  retryWebhookDelivery,
  retryWebhookEndpointDeliveries,
  type Tx,
  type WebhookAttemptRecord,
  type WebhookDeliveryRecord,
} from "@centrava/db";
import {
  type retryWebhookEndpointDeliveries as bulkRoute,
  DEFAULT_PAGE_SIZE,
  type EVENT_TYPES,
  type getWebhookDelivery,
  type listWebhookDeliveries as listRoute,
  MAX_BULK_RETRY,
  type RouteInput,
  type RouteOutput,
  type retryWebhookDelivery as retryRoute,
} from "@centrava/schemas";
import { Inject, Injectable } from "@nestjs/common";
import { AuditService, type RequestOrigin } from "../audit/audit.service.js";
import type { Principal } from "../auth/principal.js";
import { APP_DATABASE } from "../database/database.module.js";
import { ApiError } from "../http/api-error.js";

type WebhookDelivery = RouteOutput<typeof retryRoute>;
type EventType = (typeof EVENT_TYPES)[number] | "webhook.ping";

export function toWebhookDeliveryResponse(delivery: WebhookDeliveryRecord): WebhookDelivery {
  return {
    id: toPublicId("wd", delivery.id as Uuid),
    object: "webhook_delivery",
    environment: delivery.environment,
    endpoint: toPublicId("we", delivery.endpointId as Uuid),
    event: toPublicId("evt", delivery.eventId as Uuid),
    event_type: delivery.eventType as EventType,
    status: delivery.status,
    attempt_count: delivery.attemptCount,
    next_attempt_at: delivery.nextAttemptAt?.toISOString() ?? null,
    last_attempt_at: delivery.lastAttemptAt?.toISOString() ?? null,
    created_at: delivery.createdAt.toISOString(),
  };
}

function toAttemptResponse(attempt: WebhookAttemptRecord) {
  return {
    attempt_number: attempt.attemptNumber,
    attempted_at: attempt.attemptedAt.toISOString(),
    duration_ms: attempt.durationMs,
    response_status: attempt.responseStatus,
    response_body_excerpt: attempt.responseBodyExcerpt,
    error_code: attempt.errorCode,
  };
}

const deliveryNotFound = () => new ApiError("resource_not_found", "No webhook delivery with this ID.");
const endpointNotFound = () => new ApiError("resource_not_found", "No webhook endpoint with this ID.");

@Injectable()
export class WebhookDeliveriesService {
  constructor(
    @Inject(APP_DATABASE) private readonly database: AppDatabase,
    private readonly audit: AuditService,
  ) {}

  async list(
    principal: Principal,
    query: RouteInput<typeof listRoute>["query"],
  ): Promise<RouteOutput<typeof listRoute>> {
    const page = await this.database.tenantTx(principal, (tx) =>
      listWebhookDeliveries(tx, {
        limit: query.limit ?? DEFAULT_PAGE_SIZE,
        startingAfter: query.starting_after === undefined ? undefined : parsePublicId("wd", query.starting_after),
        endpointId: query.endpoint === undefined ? undefined : parsePublicId("we", query.endpoint),
        eventId: query.event === undefined ? undefined : parsePublicId("evt", query.event),
        depositId: query.deposit === undefined ? undefined : parsePublicId("dep", query.deposit),
        outflowId: query.outflow === undefined ? undefined : parsePublicId("out", query.outflow),
        statuses: query.status,
        createdGte: query["created[gte]"],
        createdLt: query["created[lt]"],
      }),
    );
    const data = page.deliveries.map(toWebhookDeliveryResponse);
    return {
      object: "list",
      data,
      has_more: page.hasMore,
      next_cursor: page.hasMore ? (data.at(-1)?.id ?? null) : null,
    };
  }

  async get(principal: Principal, id: string): Promise<RouteOutput<typeof getWebhookDelivery>> {
    return this.database.tenantTx(principal, async (tx) => {
      const delivery = await findWebhookDelivery(tx, id);
      if (delivery === undefined) throw deliveryNotFound();
      const attempts = await listWebhookAttempts(tx, id);
      return { ...toWebhookDeliveryResponse(delivery), attempts: attempts.map(toAttemptResponse) };
    });
  }

  async retry(principal: Principal, id: string, origin: RequestOrigin): Promise<WebhookDelivery> {
    return this.database.tenantTx(principal, async (tx) => {
      const delivery = await findWebhookDelivery(tx, id);
      if (delivery === undefined) throw deliveryNotFound();
      await this.assertSendable(tx, delivery.endpointId);
      const result = await retryWebhookDelivery(tx, id);
      if (result === undefined) throw new Error("webhook delivery vanished");
      if (result.before === "pending") return toWebhookDeliveryResponse(result.delivery); // already queued
      await this.audit.record(tx, principal, origin, {
        action: "webhook_delivery.manual_retry",
        target: { type: "webhook_delivery", id },
        metadata: {
          endpoint: toPublicId("we", delivery.endpointId as Uuid),
          event: toPublicId("evt", delivery.eventId as Uuid),
          from_status: result.before,
        },
      });
      return toWebhookDeliveryResponse(result.delivery);
    });
  }

  async retryEndpoint(
    principal: Principal,
    endpointId: string,
    body: RouteInput<typeof bulkRoute>["body"],
    origin: RequestOrigin,
  ): Promise<RouteOutput<typeof bulkRoute>> {
    const createdGte = new Date(body.created.gte);
    const createdLt = body.created.lt === undefined ? new Date() : new Date(body.created.lt);
    const statuses: ("failed" | "dead")[] = [...new Set(body.status ?? (["failed", "dead"] as const))];
    return this.database.tenantTx(principal, async (tx) => {
      await this.assertSendable(tx, endpointId);
      const result = await retryWebhookEndpointDeliveries(tx, endpointId, {
        statuses,
        createdGte,
        createdLt,
        limit: MAX_BULK_RETRY,
      });
      if (result.retried > 0) {
        await this.audit.record(tx, principal, origin, {
          action: "webhook_delivery.manual_retry",
          target: { type: "webhook_endpoint", id: endpointId },
          metadata: {
            bulk: true,
            statuses,
            created: { gte: createdGte.toISOString(), lt: createdLt.toISOString() },
            retried: result.retried,
            has_more: result.hasMore,
          },
        });
      }
      return { object: "webhook_delivery_retry", retried: result.retried, has_more: result.hasMore };
    });
  }

  /** Only an enabled endpoint is sent anything (the worker claims nothing for the others). */
  private async assertSendable(tx: Tx, endpointId: string): Promise<void> {
    const endpoint = await findWebhookEndpoint(tx, endpointId);
    if (endpoint === undefined) throw endpointNotFound();
    if (endpoint.status === "archived") {
      throw new ApiError(
        "webhook_endpoint_archived",
        "This webhook endpoint was deleted, so its deliveries can no longer be sent.",
      );
    }
    if (endpoint.status !== "enabled") {
      throw new ApiError(
        "webhook_endpoint_disabled",
        "This webhook endpoint is disabled, so nothing is sent to it. Enable it first, then retry.",
      );
    }
  }
}
