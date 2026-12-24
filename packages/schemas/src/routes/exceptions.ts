// Exceptions (P5-T11, PRD FR-EXC-1): things a person must look at, opened by the indexer and the
// processor, never silently dropped. The API reads them and moves them through their statuses with
// a trail. The object without `trail` is the `data.object` of `exception.opened` and
// `exception.resolved` webhook events (webhooks.md §3).
import { z } from "zod";
import {
  expandQuery,
  listOf,
  paginationQuery,
  publicId,
  repeatableQuery,
  timeRangeQuery,
  timestamp,
} from "../contract/common.js";
import { defineRoute } from "../contract/route.js";

export const EXCEPTION_TYPES = [
  "unmatched_deposit",
  "unsupported_asset",
  "decode_failed",
  "indexer_gap",
  "indexer_reset",
  "reconciliation_discrepancy",
  "posting_failed",
  "webhook_dead_letter",
  "replay_divergence",
  "clawback",
  "webhook_endpoint_disabled",
] as const;
export const EXCEPTION_STATUSES = ["open", "investigating", "resolved", "dismissed"] as const;
const SEVERITIES = ["info", "warning", "critical"] as const;

const actor = z
  .object({
    type: z.enum(["system", "user", "api_key"]),
    id: z.string().nullable().meta({ description: "`usr_…` or `key_…`; null for the system." }),
  })
  .meta({ description: "Who did it." });

const TrailEntrySchema = z
  .object({
    action: z.enum(["opened", "commented", "status_changed", "linked"]),
    status: z.enum(EXCEPTION_STATUSES).nullable().meta({ description: "The new status, for `status_changed`." }),
    note: z.string().nullable(),
    actor,
    created_at: timestamp,
  })
  .meta({ id: "ExceptionTrailEntry", description: "One step in an exception's history. Never changed." });

export const ExceptionSchema = z
  .object({
    id: publicId("exc"),
    object: z.literal("exception"),
    environment: z.enum(["testnet", "mainnet"]),
    type: z.enum(EXCEPTION_TYPES),
    severity: z.enum(SEVERITIES),
    status: z.enum(EXCEPTION_STATUSES).meta({
      description:
        "`open` → `investigating` → `resolved` or `dismissed`. Closing (resolved, dismissed) is final; if the problem happens again, a new exception opens.",
    }),
    title: z
      .string()
      .meta({ examples: ["Deposit of 5 USDC to Main vault could not be attributed (unknown_routing_id)"] }),
    subject: z
      .object({
        type: z.enum(["deposit", "outflow", "chain_event", "webhook_endpoint", "destination"]),
        id: z.string().meta({ examples: ["dep_01jfzq3v8se6fa5gq2k1v0m3xd"] }),
      })
      .nullable()
      .meta({ description: "What the exception is about; null for problems with no single record." }),
    details: z
      .record(z.string(), z.unknown())
      .meta({ description: "Evidence for people (IDs, ledgers, amounts as strings). Its keys depend on `type`." }),
    opened_at: timestamp,
    resolved_at: timestamp.nullable(),
    resolution_note: z.string().nullable().meta({ description: "Why it was resolved or dismissed." }),
    trail: z.array(TrailEntrySchema).optional().meta({ description: "Only with `expand[]=trail`. Oldest first." }),
  })
  .meta({ id: "Exception", description: "Something a person must look at, with its resolution trail." });

export const ExceptionListSchema = listOf(ExceptionSchema, "ExceptionList");

const exceptionExpand = expandQuery(["trail"]);
const exceptionParams = z.strictObject({ id: publicId("exc") });

export const listExceptions = defineRoute({
  operationId: "listExceptions",
  method: "get",
  path: "/v1/exceptions",
  tag: "Exceptions",
  summary: "List exceptions",
  description:
    "Newest first. Repeat `status` for several (`status=open&status=investigating` lists what still needs work). When a destination already has 20 open `unmatched_deposit` or `unsupported_asset` exceptions, later ones are collected in one exception about the destination: `details.collective` is true and `details.count` says how many reports it holds. `GET /v1/deposits?exception=` lists the deposits it collected.",
  access: { permission: "exceptions:read" },
  request: {
    query: z.strictObject({
      ...paginationQuery("exc"),
      status: repeatableQuery(EXCEPTION_STATUSES).meta({ description: "Only exceptions with these statuses." }),
      type: z.enum(EXCEPTION_TYPES).optional().meta({ description: "Only exceptions of this type." }),
      severity: z.enum(SEVERITIES).optional().meta({ description: "Only exceptions of this severity." }),
      deposit: publicId("dep").optional().meta({
        description: "Only exceptions about this deposit, including a collective exception that collected it.",
      }),
      outflow: publicId("out").optional().meta({ description: "Only exceptions about this outflow." }),
      ...timeRangeQuery("opened", "exceptions"),
      ...exceptionExpand,
    }),
  },
  response: { status: 200, description: "A page of exceptions.", schema: ExceptionListSchema },
});

export const getException = defineRoute({
  operationId: "getException",
  method: "get",
  path: "/v1/exceptions/{id}",
  tag: "Exceptions",
  summary: "Get an exception",
  access: { permission: "exceptions:read" },
  request: { params: exceptionParams, query: z.strictObject({ ...exceptionExpand }) },
  response: { status: 200, description: "The exception.", schema: ExceptionSchema },
  errors: ["resource_not_found"],
});

const note = z
  .string()
  .trim()
  .min(1)
  .max(2000)
  .meta({ description: "Added to the trail. Required to resolve or dismiss. No secrets or personal data." });

export const updateException = defineRoute({
  operationId: "updateException",
  method: "patch",
  path: "/v1/exceptions/{id}",
  tag: "Exceptions",
  summary: "Change an exception's status or add a note",
  description:
    "Send `status` to move the exception (`open`, `investigating`, `resolved`, `dismissed`), `note` to add a note, or both. Resolving or dismissing needs a note, which becomes the resolution note; it is final and sends `exception.resolved`. A closed exception still takes notes. Every change is added to the trail, and status changes to the audit log. Not idempotent: a retried note is added twice.",
  access: { permission: "exceptions:write" },
  request: {
    params: exceptionParams,
    query: z.strictObject({ ...exceptionExpand }),
    body: z
      .strictObject({ status: z.enum(EXCEPTION_STATUSES).optional(), note: note.optional() })
      .refine((body) => body.status !== undefined || body.note !== undefined, {
        message: "send status, note or both",
      })
      .refine((body) => !(body.status === "resolved" || body.status === "dismissed") || body.note !== undefined, {
        message: "resolving or dismissing needs a note",
        path: ["note"],
      }),
  },
  response: { status: 200, description: "The exception after the change.", schema: ExceptionSchema },
  errors: ["resource_not_found", "exception_closed"],
});
