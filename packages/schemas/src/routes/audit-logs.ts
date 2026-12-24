// The audit log (security-architecture.md §4, PRD FR-AUD-1/2): who did what in the organization,
// readable by owners and admins (`audit:read`, which no API key can hold). Entries are written by
// the platform and never changed; they hold no secrets.
import { z } from "zod";
import { AUDIT_ACTION_NAMES, AUDIT_TARGET_TYPE_NAMES } from "../audit/audit-actions.js";
import { listOf, paginationQuery, publicId, repeatableQuery, timeRangeQuery, timestamp } from "../contract/common.js";
import { defineRoute } from "../contract/route.js";

export const AuditLogSchema = z
  .object({
    id: publicId("aud"),
    object: z.literal("audit_log"),
    action: z.enum(AUDIT_ACTION_NAMES),
    created_at: timestamp,
    environment: z.enum(["testnet", "mainnet"]).nullable().meta({
      description: "Null for organization-wide actions (members, settings), which show in both environments.",
    }),
    actor: z
      .object({
        type: z.enum(["user", "api_key", "system"]),
        id: z
          .string()
          .nullable()
          .meta({ description: "`usr_…` for a member, `key_…` for an API key, null for the system." }),
        label: z.string().meta({ description: "Who it was at the time (an email address or key name)." }),
      })
      .meta({ description: "Who did it." }),
    target: z
      .object({
        type: z.enum(AUDIT_TARGET_TYPE_NAMES),
        id: z
          .string()
          .nullable()
          .meta({ description: "The target's ID (`dst_…`, `key_…`, …); null for targets without a public ID." }),
      })
      .nullable()
      .meta({ description: "What it was done to." }),
    request_id: z.string().nullable().meta({ description: "The request that did it (`Centrava-Request-Id`)." }),
    ip: z.string().nullable().meta({ description: "The client address the request came from." }),
    user_agent: z.string().nullable(),
    metadata: z
      .record(z.string(), z.unknown())
      .meta({ description: "What changed, per action. Never secrets; IDs are public IDs." }),
  })
  .meta({ id: "AuditLog", description: "One action in the organization's audit log." });

export const AuditLogListSchema = listOf(AuditLogSchema, "AuditLogList");

export const listAuditLogs = defineRoute({
  operationId: "listAuditLogs",
  method: "get",
  path: "/v1/audit-logs",
  tag: "Audit log",
  summary: "List audit log entries",
  description:
    "Newest first, with stable pages. Dashboard session only: `audit:read` belongs to owners and admins, and no API key can hold it. Shows the entries of this environment and the organization-wide ones. Repeat `action` for several.",
  access: { permission: "audit:read" },
  request: {
    query: z.strictObject({
      ...paginationQuery("aud"),
      action: repeatableQuery(AUDIT_ACTION_NAMES).meta({ description: "Only these actions." }),
      actor: z
        .union([publicId("usr"), publicId("key")])
        .optional()
        .meta({ description: "Only actions by this member (`usr_…`) or API key (`key_…`)." }),
      ...timeRangeQuery("created", "entries"),
    }),
  },
  response: { status: 200, description: "A page of audit log entries.", schema: AuditLogListSchema },
});
