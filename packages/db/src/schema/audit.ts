// The audit log (data-model.md §4.10, security-architecture.md §4). Append-only; never secrets.
import { sql } from "drizzle-orm";
import { check, foreignKey, index, inet, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { createdAt, jsonObject, primaryId } from "./columns.js";
import { actorType, environment } from "./enums.js";
import { organizations } from "./organizations.js";

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: primaryId(),
    orgId: uuid("org_id").notNull(),
    /** Null for organization-wide actions such as a member's role change. */
    environment: environment("environment"),
    actorType: actorType("actor_type").notNull(),
    actorId: uuid("actor_id"),
    /** Who it was at the time (an email or key name), kept even if the actor is deleted later. */
    actorLabel: text("actor_label").notNull(),
    /** e.g. `api_key.created`, `member.role_changed`. */
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: uuid("target_id"),
    requestId: text("request_id"),
    ip: inet("ip"),
    userAgent: text("user_agent"),
    /** Changed fields where useful. Never secrets. */
    metadata: jsonObject("metadata"),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({ name: "audit_logs_org_fk", columns: [t.orgId], foreignColumns: [organizations.id] }),
    index("audit_logs_org_idx").on(t.orgId, t.id),
    check("audit_logs_actor_check", sql`(${t.actorType} = 'system') = (${t.actorId} IS NULL)`),
    check("audit_logs_actor_label_check", sql`char_length(${t.actorLabel}) BETWEEN 1 AND 255`),
    check("audit_logs_action_check", sql`${t.action} ~ '^[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)+$'`),
    check("audit_logs_target_check", sql`${t.targetId} IS NULL OR ${t.targetType} IS NOT NULL`),
    check("audit_logs_user_agent_check", sql`${t.userAgent} IS NULL OR char_length(${t.userAgent}) <= 1024`),
    check("audit_logs_metadata_check", sql`jsonb_typeof(${t.metadata}) = 'object'`),
  ],
);
