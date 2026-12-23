// Creating, listing and revoking API keys (P5-T04, security-architecture.md §1.2). Each change is
// written together with its audit entry, in one tenant transaction.
import { newUuid, parsePublicId, toPublicId, type Uuid } from "@centrava/core";
import {
  type ApiKeyRecord,
  type AppDatabase,
  insertApiKey,
  insertAuditLog,
  listApiKeys,
  revokeApiKey,
  type Tx,
} from "@centrava/db";
import {
  type createApiKey,
  DEFAULT_PAGE_SIZE,
  type listApiKeys as listApiKeysRoute,
  type Permission,
  type RouteInput,
  type RouteOutput,
  type revokeApiKey as revokeApiKeyRoute,
} from "@centrava/schemas";
import { Inject, Injectable } from "@nestjs/common";
import { generateApiKey, hashApiKey } from "../auth/api-keys/api-key-format.js";
import { ApiKeyPeppers } from "../auth/api-keys/peppers.js";
import type { Principal, UserActor } from "../auth/principal.js";
import { API_ENV, type ApiEnv } from "../config/env.js";
import { APP_DATABASE } from "../database/database.module.js";
import { ApiError } from "../http/api-error.js";

/** Sensitive actions need a sign-in this recent (security-architecture.md §1.1). */
export const FRESH_AUTHENTICATION_MS = 10 * 60 * 1000;

/** Where a request came from, for its audit entry. */
export interface RequestOrigin {
  requestId: string | null;
  ip: string | null;
  userAgent: string | null;
}

type ApiKeyResponse = RouteOutput<typeof revokeApiKeyRoute>;

export function toApiKeyResponse(key: ApiKeyRecord, now = new Date()): ApiKeyResponse {
  const status =
    key.revokedAt !== null ? "revoked" : key.expiresAt !== null && key.expiresAt <= now ? "expired" : "active";
  return {
    id: toPublicId("key", key.id as Uuid),
    object: "api_key",
    name: key.name,
    environment: key.environment,
    prefix: key.prefix,
    last4: key.last4,
    permissions: key.permissions as Permission[],
    status,
    created_at: key.createdAt.toISOString(),
    last_used_at: key.lastUsedAt?.toISOString() ?? null,
    expires_at: key.expiresAt?.toISOString() ?? null,
    revoked_at: key.revokedAt?.toISOString() ?? null,
  };
}

/** Keys are managed by people in the dashboard, never by another key. */
function signedInMember(principal: Principal): UserActor {
  if (principal.actor.type !== "user") {
    throw new ApiError("permission_denied", "API keys are managed from the dashboard, not with an API key.");
  }
  return principal.actor;
}

@Injectable()
export class ApiKeysService {
  private readonly peppers: ApiKeyPeppers;

  constructor(
    @Inject(API_ENV) env: ApiEnv,
    @Inject(APP_DATABASE) private readonly database: AppDatabase,
  ) {
    this.peppers = new ApiKeyPeppers(env);
  }

  async create(
    principal: Principal,
    body: RouteInput<typeof createApiKey>["body"],
    origin: RequestOrigin,
  ): Promise<RouteOutput<typeof createApiKey>> {
    const member = signedInMember(principal);
    if (Date.now() - member.authenticatedAt.getTime() > FRESH_AUTHENTICATION_MS) {
      throw new ApiError(
        "reauthentication_required",
        "Sign in again to create an API key (sign-ins older than 10 minutes do not count).",
      );
    }
    // A member cannot hand a key more than they hold themselves (no escalation through keys).
    const beyond = body.permissions.filter((permission) => !principal.permissions.has(permission));
    if (beyond.length > 0) {
      throw new ApiError(
        "permission_denied",
        `You cannot give a key permissions you do not hold: ${beyond.join(", ")}.`,
      );
    }
    const expiresAt = body.expires_at === undefined ? null : new Date(body.expires_at);
    if (expiresAt !== null && expiresAt.getTime() <= Date.now()) {
      throw new ApiError("validation_failed", "The expiry must be in the future.", {
        errors: [{ field: "body.expires_at", code: "invalid_value", message: "must be in the future" }],
      });
    }

    const generated = generateApiKey(principal.environment);
    const { version, pepper } = this.peppers.current();
    const id = newUuid();
    const key = await this.database.tenantTx(principal, async (tx) => {
      const created = await insertApiKey(tx, {
        id,
        orgId: principal.orgId,
        environment: principal.environment,
        name: body.name,
        prefix: generated.prefix,
        secretHash: hashApiKey(generated.key, pepper),
        pepperVersion: version,
        last4: generated.last4,
        permissions: body.permissions,
        createdBy: member.userId,
        expiresAt,
      });
      await this.audit(tx, principal, member, origin, "api_key.created", id, {
        name: body.name,
        prefix: generated.prefix,
        permissions: body.permissions,
        expires_at: body.expires_at ?? null,
      });
      return created;
    });
    return { ...toApiKeyResponse(key), secret: generated.key };
  }

  async list(
    principal: Principal,
    query: RouteInput<typeof listApiKeysRoute>["query"],
  ): Promise<RouteOutput<typeof listApiKeysRoute>> {
    signedInMember(principal);
    const startingAfter = query.starting_after === undefined ? undefined : parsePublicId("key", query.starting_after);
    const { keys, hasMore } = await this.database.tenantTx(principal, (tx) =>
      listApiKeys(tx, { limit: query.limit ?? DEFAULT_PAGE_SIZE, startingAfter }),
    );
    const data = keys.map((key) => toApiKeyResponse(key));
    return { object: "list", data, has_more: hasMore, next_cursor: hasMore ? (data.at(-1)?.id ?? null) : null };
  }

  async revoke(principal: Principal, id: string, origin: RequestOrigin): Promise<ApiKeyResponse> {
    const member = signedInMember(principal);
    const result = await this.database.tenantTx(principal, async (tx) => {
      const outcome = await revokeApiKey(tx, id, member.userId);
      if (outcome?.revoked === true) {
        await this.audit(tx, principal, member, origin, "api_key.revoked", id, { prefix: outcome.key.prefix });
      }
      return outcome;
    });
    if (result === undefined) throw new ApiError("resource_not_found", "No API key with this ID.");
    return toApiKeyResponse(result.key);
  }

  private async audit(
    tx: Tx,
    principal: Principal,
    member: UserActor,
    origin: RequestOrigin,
    action: string,
    targetId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await insertAuditLog(tx, {
      id: newUuid(),
      orgId: principal.orgId,
      environment: principal.environment,
      actorType: "user",
      actorId: member.userId,
      actorLabel: member.label,
      action,
      targetType: "api_key",
      targetId,
      ...origin,
      metadata,
    });
  }
}
