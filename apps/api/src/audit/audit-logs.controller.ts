// The audit log for owners and admins (security-architecture.md §4, PRD FR-AUD-1). Entries are
// shown as stored, with every database ID turned into its public ID: actors are `usr_…` or
// `key_…`, and a target is shown with the prefix of its type (AUDIT_TARGET_TYPES).
import { parsePublicId, toPublicId, type Uuid } from "@centrava/core";
import { type AppDatabase, type AuditLogRecord, listAuditLogs } from "@centrava/db";
import {
  AUDIT_TARGET_TYPES,
  type AuditTargetType,
  DEFAULT_PAGE_SIZE,
  listAuditLogs as listRoute,
  type RouteInput,
  type RouteOutput,
} from "@centrava/schemas";
import { Controller, Inject, Logger } from "@nestjs/common";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { APP_DATABASE } from "../database/database.module.js";
import { Input, Route } from "../http/route.js";

type AuditLogResponse = RouteOutput<typeof listRoute>["data"][number];

function isTargetType(type: string): type is AuditTargetType {
  return Object.hasOwn(AUDIT_TARGET_TYPES, type);
}

export function toAuditLogResponse(entry: AuditLogRecord, logger?: Logger): AuditLogResponse {
  let target: AuditLogResponse["target"] = null;
  if (entry.targetType !== null) {
    if (isTargetType(entry.targetType)) {
      const prefix = AUDIT_TARGET_TYPES[entry.targetType];
      target = {
        type: entry.targetType,
        id: prefix === null || entry.targetId === null ? null : toPublicId(prefix, entry.targetId as Uuid),
      };
    } else {
      // Writers are typed with AUDIT_TARGET_TYPES; an unknown type is shown without its target
      // rather than with a raw database ID.
      logger?.warn({ auditLog: entry.id, targetType: entry.targetType }, "audit entry with an unknown target type");
    }
  }
  const actorId =
    entry.actorId === null ? null : toPublicId(entry.actorType === "api_key" ? "key" : "usr", entry.actorId as Uuid);
  return {
    id: toPublicId("aud", entry.id as Uuid),
    object: "audit_log",
    action: entry.action as AuditLogResponse["action"],
    created_at: entry.createdAt.toISOString(),
    environment: entry.environment,
    actor: { type: entry.actorType, id: actorId, label: entry.actorLabel },
    target,
    request_id: entry.requestId,
    ip: entry.ip,
    user_agent: entry.userAgent,
    metadata: entry.metadata,
  };
}

@Controller()
export class AuditLogsController {
  private readonly logger = new Logger("AuditLogs");

  constructor(@Inject(APP_DATABASE) private readonly database: AppDatabase) {}

  @Route(listRoute)
  async list(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof listRoute>,
  ): Promise<RouteOutput<typeof listRoute>> {
    const { query } = input;
    const actor =
      query.actor === undefined
        ? undefined
        : query.actor.startsWith("key_")
          ? { type: "api_key" as const, id: parsePublicId("key", query.actor) }
          : { type: "user" as const, id: parsePublicId("usr", query.actor) };
    const page = await this.database.tenantTx(principal, (tx) =>
      listAuditLogs(tx, {
        limit: query.limit ?? DEFAULT_PAGE_SIZE,
        startingAfter: query.starting_after === undefined ? undefined : parsePublicId("aud", query.starting_after),
        actions: query.action,
        actor,
        createdGte: query["created[gte]"],
        createdLt: query["created[lt]"],
      }),
    );
    const data = page.entries.map((entry) => toAuditLogResponse(entry, this.logger));
    return {
      object: "list",
      data,
      has_more: page.hasMore,
      next_cursor: page.hasMore ? (data.at(-1)?.id ?? null) : null,
    };
  }
}
