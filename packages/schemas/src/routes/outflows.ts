// Outflows, read-only (P5-T10): tokens that left one of the organization's destinations. Centrava
// only records them; the business moved them (non-custodial, ADR-0003). The same object is the
// `data.object` of the `outflow.detected` webhook event, so a field added here must be added there.
import { z } from "zod";
import {
  AssetRefSchema,
  createdRangeQuery,
  expandQuery,
  formattedAmount,
  ledgerRangeQuery,
  listOf,
  paginationQuery,
  publicId,
  rawAmount,
  timestamp,
} from "../contract/common.js";
import { defineRoute } from "../contract/route.js";
import { EvidenceSchema, transactionHash } from "./deposits.js";
import { JournalEntrySchema } from "./ledger.js";
import { NETWORKS } from "./organization.js";

const OUTFLOW_KINDS = ["transfer", "burn", "clawback"] as const;
const CLASSIFICATIONS = ["unclassified", "customer_withdrawal", "treasury", "refund"] as const;

export const OutflowSchema = z
  .object({
    id: publicId("out"),
    object: z.literal("outflow"),
    environment: z.enum(["testnet", "mainnet"]),
    kind: z.enum(OUTFLOW_KINDS).meta({
      description:
        "`transfer`: sent to `to`. `burn`: destroyed by the destination. `clawback`: taken back by the asset's issuer (an exception is opened).",
    }),
    destination: publicId("dst").meta({ description: "The destination the tokens left." }),
    internal_transfer_to: publicId("dst")
      .nullable()
      .meta({ description: "Set when the tokens went to another of your destinations (an internal transfer)." }),
    classification_status: z
      .enum(CLASSIFICATIONS)
      .meta({ description: "What the outflow was for. Classifying arrives in Beta; until then `unclassified`." }),
    asset: AssetRefSchema,
    amount: rawAmount,
    amount_formatted: formattedAmount,
    network: z.enum(NETWORKS),
    transaction_hash: z.string(),
    operation_index: z.number().int(),
    event_index: z.number().int(),
    ledger: z.number().int(),
    ledger_closed_at: timestamp,
    from: z.string().meta({ description: "The destination's address." }),
    to: z.string().nullable().meta({ description: "The receiver; null for a burn or clawback." }),
    reconciliation_status: z.enum(["unreconciled", "reconciled", "discrepancy"]),
    journal_entry: z
      .union([publicId("je"), JournalEntrySchema])
      .nullable()
      .meta({ description: "The entry that posted it (`expand[]=journal_entry` for the object); null if failed." }),
    evidence: EvidenceSchema.optional().meta({ description: "Only with `expand[]=evidence`." }),
    created_at: timestamp,
  })
  .meta({ id: "Outflow", description: "Tokens that left one of your destinations. Centrava only records them." });

export const OutflowListSchema = listOf(OutflowSchema, "OutflowList");

const outflowExpand = expandQuery(["journal_entry", "evidence"]);

export const listOutflows = defineRoute({
  operationId: "listOutflows",
  method: "get",
  path: "/v1/outflows",
  tag: "Outflows",
  summary: "List outflows",
  description:
    "Newest first, with the same stable pages as deposits. `expand[]=journal_entry` also needs `ledger:read`.",
  access: { permission: "outflows:read" },
  request: {
    query: z.strictObject({
      ...paginationQuery("out"),
      destination: publicId("dst").optional().meta({ description: "Only outflows from this destination." }),
      asset: publicId("ast").optional().meta({ description: "Only outflows of this asset." }),
      kind: z.enum(OUTFLOW_KINDS).optional().meta({ description: "Only outflows of this kind." }),
      classification_status: z
        .enum(CLASSIFICATIONS)
        .optional()
        .meta({ description: "Only outflows with this classification." }),
      transaction_hash: transactionHash.optional(),
      ...createdRangeQuery(),
      ...ledgerRangeQuery(),
      ...outflowExpand,
    }),
  },
  response: { status: 200, description: "A page of outflows.", schema: OutflowListSchema },
});

export const getOutflow = defineRoute({
  operationId: "getOutflow",
  method: "get",
  path: "/v1/outflows/{id}",
  tag: "Outflows",
  summary: "Get an outflow",
  description: "`expand[]=journal_entry` also needs `ledger:read`.",
  access: { permission: "outflows:read" },
  request: { params: z.strictObject({ id: publicId("out") }), query: z.strictObject({ ...outflowExpand }) },
  response: { status: 200, description: "The outflow.", schema: OutflowSchema },
  errors: ["resource_not_found"],
});
