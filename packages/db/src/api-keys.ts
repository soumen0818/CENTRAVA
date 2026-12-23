// API key management for the API (P5-T04), run inside `tenantTx` as centrava_app, so row-level
// security limits every statement to the principal's organization and environment. centrava_app
// cannot read `secret_hash` (migration 0009): every statement names its columns.
import { and, desc, eq, isNull, lt, or, sql } from "drizzle-orm";
import { auditLogs } from "./schema/audit.js";
import { apiKeys } from "./schema/developer.js";
import type { Environment, Tx } from "./tenant.js";

/** Everything about a key except its hash. */
export interface ApiKeyRecord {
  id: string;
  environment: Environment;
  name: string;
  prefix: string;
  last4: string;
  permissions: string[];
  createdBy: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
}

const RECORD = {
  id: apiKeys.id,
  environment: apiKeys.environment,
  name: apiKeys.name,
  prefix: apiKeys.prefix,
  last4: apiKeys.last4,
  permissions: apiKeys.permissions,
  createdBy: apiKeys.createdBy,
  createdAt: apiKeys.createdAt,
  lastUsedAt: apiKeys.lastUsedAt,
  expiresAt: apiKeys.expiresAt,
  revokedAt: apiKeys.revokedAt,
};

export interface NewApiKey {
  id: string;
  orgId: string;
  environment: Environment;
  name: string;
  prefix: string;
  secretHash: Uint8Array;
  pepperVersion: number;
  last4: string;
  permissions: string[];
  createdBy: string;
  expiresAt: Date | null;
}

export async function insertApiKey(tx: Tx, key: NewApiKey): Promise<ApiKeyRecord> {
  const [row] = await tx.insert(apiKeys).values(key).returning(RECORD);
  if (row === undefined) throw new Error("insert into api_keys returned no row");
  return row;
}

/** A page of the tenant's keys, newest first (UUIDv7 IDs are time-ordered). */
export async function listApiKeys(
  tx: Tx,
  options: { limit: number; startingAfter?: string | undefined },
): Promise<{ keys: ApiKeyRecord[]; hasMore: boolean }> {
  const rows = await tx
    .select(RECORD)
    .from(apiKeys)
    .where(options.startingAfter === undefined ? undefined : lt(apiKeys.id, options.startingAfter))
    .orderBy(desc(apiKeys.id))
    .limit(options.limit + 1);
  return { keys: rows.slice(0, options.limit), hasMore: rows.length > options.limit };
}

export async function findApiKey(tx: Tx, id: string): Promise<ApiKeyRecord | undefined> {
  const [row] = await tx.select(RECORD).from(apiKeys).where(eq(apiKeys.id, id)).limit(1);
  return row;
}

/**
 * Revokes the key if it is not revoked yet. Returns the key (unchanged if it was already revoked)
 * and whether this call revoked it; undefined if the tenant has no such key.
 */
export async function revokeApiKey(
  tx: Tx,
  id: string,
  revokedBy: string,
): Promise<{ key: ApiKeyRecord; revoked: boolean } | undefined> {
  const [row] = await tx
    .update(apiKeys)
    .set({ revokedAt: sql`now()`, revokedBy })
    .where(and(eq(apiKeys.id, id), isNull(apiKeys.revokedAt)))
    .returning(RECORD);
  if (row !== undefined) return { key: row, revoked: true };
  const existing = await findApiKey(tx, id);
  return existing === undefined ? undefined : { key: existing, revoked: false };
}

/** Sets `last_used_at` unless it was set less than a minute ago (by any API process). */
export async function recordApiKeyUse(tx: Tx, id: string): Promise<void> {
  await tx
    .update(apiKeys)
    .set({ lastUsedAt: sql`now()` })
    .where(
      and(eq(apiKeys.id, id), or(isNull(apiKeys.lastUsedAt), lt(apiKeys.lastUsedAt, sql`now() - interval '1 minute'`))),
    );
}

/** One audit entry (security-architecture.md §4). Never put secrets in `metadata`. */
export interface AuditEntry {
  orgId: string;
  environment: Environment | null;
  actorType: "user" | "api_key";
  actorId: string;
  actorLabel: string;
  action: string;
  /** Both null for an action without a target object. */
  targetType: string | null;
  targetId: string | null;
  requestId: string | null;
  ip: string | null;
  userAgent: string | null;
  metadata: Record<string, unknown>;
}

export async function insertAuditLog(tx: Tx, entry: AuditEntry & { id: string }): Promise<void> {
  await tx.insert(auditLogs).values(entry);
}
