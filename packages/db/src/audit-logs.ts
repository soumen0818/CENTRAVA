// The audit log for the API (security-architecture.md §4): the tenant's entries, read inside
// `tenantTx` as centrava_app under row-level security, which also shows the organization-wide
// entries (no environment) in both environments. Entries are immutable (trigger, migration 0009).
import { and, desc, eq, gte, inArray, lt, type SQL } from "drizzle-orm";
import { auditLogs } from "./schema/index.js";
import type { Environment, Tx } from "./tenant.js";

export interface AuditLogRecord {
  id: string;
  environment: Environment | null;
  actorType: "user" | "api_key" | "system";
  actorId: string | null;
  actorLabel: string;
  action: string;
  targetType: string | null;
  targetId: string | null;
  requestId: string | null;
  ip: string | null;
  userAgent: string | null;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

/** A page of the tenant's audit entries, newest first (keyset on the UUIDv7 ID). */
export async function listAuditLogs(
  tx: Tx,
  filters: {
    limit: number;
    startingAfter?: string | undefined;
    actions?: readonly string[] | undefined;
    actor?: { type: "user" | "api_key"; id: string } | undefined;
    createdGte?: Date | undefined;
    createdLt?: Date | undefined;
  },
): Promise<{ entries: AuditLogRecord[]; hasMore: boolean }> {
  const conditions: (SQL | undefined)[] = [
    filters.startingAfter === undefined ? undefined : lt(auditLogs.id, filters.startingAfter),
    filters.actions === undefined || filters.actions.length === 0
      ? undefined
      : inArray(auditLogs.action, [...filters.actions]),
    filters.actor === undefined
      ? undefined
      : and(eq(auditLogs.actorType, filters.actor.type), eq(auditLogs.actorId, filters.actor.id)),
    filters.createdGte === undefined ? undefined : gte(auditLogs.createdAt, filters.createdGte),
    filters.createdLt === undefined ? undefined : lt(auditLogs.createdAt, filters.createdLt),
  ];
  const rows = await tx
    .select({
      id: auditLogs.id,
      environment: auditLogs.environment,
      actorType: auditLogs.actorType,
      actorId: auditLogs.actorId,
      actorLabel: auditLogs.actorLabel,
      action: auditLogs.action,
      targetType: auditLogs.targetType,
      targetId: auditLogs.targetId,
      requestId: auditLogs.requestId,
      ip: auditLogs.ip,
      userAgent: auditLogs.userAgent,
      metadata: auditLogs.metadata,
      createdAt: auditLogs.createdAt,
    })
    .from(auditLogs)
    .where(and(...conditions))
    .orderBy(desc(auditLogs.id))
    .limit(filters.limit + 1);
  return { entries: rows.slice(0, filters.limit), hasMore: rows.length > filters.limit };
}
