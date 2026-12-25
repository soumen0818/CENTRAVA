// Deposits, read-only (P5-T10, indexer-and-processing.md §4). Only the processor creates deposits,
// from allow-listed token events on a destination. The same object is the `data.object` of the
// `deposit.*` webhook events (webhooks.md §3), so a field added here must be added there too.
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
  timeRangeQuery,
  timestamp,
} from "../contract/common.js";
import { defineRoute } from "../contract/route.js";
import { CustomerSchema } from "./customers.js";
import { JournalEntrySchema } from "./ledger.js";
import { NETWORKS } from "./organization.js";

export const DEPOSIT_STATUSES = ["credited", "unmatched", "failed"] as const;

export const transactionHash = z
  .string()
  .regex(/^[0-9a-f]{64}$/)
  .meta({ description: "The transaction hash (64 lower-case hex characters)." });

/** The stored chain event a deposit or outflow was decoded from (`expand[]=evidence`). */
export const EvidenceSchema = z
  .object({
    chain_event: z.object({
      id: publicId("cev"),
      event_id: z.string().meta({ description: "The RPC event ID.", examples: ["0005299987857436672-0000000001"] }),
      contract_id: z.string().meta({ description: "The token contract that emitted the event." }),
      type: z.enum(["contract", "system"]),
      topics_xdr: z.array(z.string()).meta({ description: "The event topics, base64 XDR, exactly as received." }),
      value_xdr: z.string().meta({ description: "The event value, base64 XDR, exactly as received." }),
      decoder_version: z.number().int().meta({ description: "The decoder version that read the event." }),
    }),
    explorer_url: z
      .string()
      .nullable()
      .meta({ description: "The transaction in a public block explorer; null on a local network." }),
  })
  .meta({ id: "Evidence", description: "The on-chain event behind the object, to check it independently." });

export const DepositSchema = z
  .object({
    id: publicId("dep"),
    object: z.literal("deposit"),
    environment: z.enum(["testnet", "mainnet"]),
    status: z.enum(DEPOSIT_STATUSES).meta({
      description:
        "`credited`: posted to the customer. `unmatched`: posted to suspense, an exception is open. `failed`: not posted.",
    }),
    attribution_status: z.enum(["attributed", "unmatched", "manually_attributed"]),
    unmatched_reason: z
      .enum(["no_routing_id", "unknown_routing_id", "address_disabled", "unsupported_memo_type"])
      .nullable()
      .meta({ description: "Why the deposit could not be attributed. Kept after a manual attribution." }),
    reconciliation_status: z.enum(["unreconciled", "reconciled", "discrepancy"]),
    customer: z
      .union([publicId("cus"), CustomerSchema])
      .nullable()
      .meta({ description: "The customer credited (`expand[]=customer` for the object); null when unmatched." }),
    deposit_address: publicId("addr")
      .nullable()
      .meta({ description: "The address paid. Also set when it was disabled (the deposit is then unmatched)." }),
    destination: publicId("dst"),
    asset: AssetRefSchema,
    amount: rawAmount,
    amount_formatted: formattedAmount,
    network: z.enum(NETWORKS),
    transaction_hash: z.string(),
    operation_index: z.number().int(),
    event_index: z.number().int(),
    ledger: z.number().int(),
    ledger_closed_at: timestamp,
    from: z.string().nullable().meta({ description: "The sender; null when the issuer minted the tokens." }),
    to: z.string().meta({ description: "The destination's address." }),
    routing_kind: z
      .enum(["u64", "text", "bytes", "none"])
      .meta({ description: "What the payment carried to name its customer." }),
    routing_value: z
      .string()
      .nullable()
      .meta({ description: "Exactly what it carried (a u64 as a decimal string); null for `none`." }),
    journal_entry: z
      .union([publicId("je"), JournalEntrySchema])
      .nullable()
      .meta({ description: "The entry that posted it (`expand[]=journal_entry` for the object); null if failed." }),
    evidence: EvidenceSchema.optional().meta({ description: "Only with `expand[]=evidence`." }),
    created_at: timestamp,
  })
  .meta({ id: "Deposit", description: "Tokens that arrived at one of your destinations, and whose they are." });

export const DepositListSchema = listOf(DepositSchema, "DepositList");

const depositExpand = expandQuery(["customer", "journal_entry", "evidence"]);

export const listDeposits = defineRoute({
  operationId: "listDeposits",
  method: "get",
  path: "/v1/deposits",
  tag: "Deposits",
  summary: "List deposits",
  description:
    "Newest first. Pages stay stable while new deposits arrive: a cursor never repeats or skips a deposit that existed when the first page was read. `expand[]=customer` also needs `customers:read`, and `expand[]=journal_entry` needs `ledger:read`.",
  access: { permission: "deposits:read" },
  request: {
    query: z.strictObject({
      ...paginationQuery("dep"),
      status: z.enum(DEPOSIT_STATUSES).optional().meta({ description: "Only deposits with this status." }),
      customer: publicId("cus").optional().meta({ description: "Only this customer's deposits." }),
      deposit_address: publicId("addr").optional().meta({ description: "Only deposits to this address." }),
      destination: publicId("dst").optional().meta({ description: "Only deposits to this destination." }),
      asset: publicId("ast").optional().meta({ description: "Only deposits of this asset." }),
      exception: publicId("exc").optional().meta({
        description: "Only deposits this exception is about, including those a collective exception collected.",
      }),
      transaction_hash: transactionHash.optional(),
      ...createdRangeQuery(),
      ...ledgerRangeQuery(),
      ...depositExpand,
    }),
  },
  response: { status: 200, description: "A page of deposits.", schema: DepositListSchema },
});

export const getDeposit = defineRoute({
  operationId: "getDeposit",
  method: "get",
  path: "/v1/deposits/{id}",
  tag: "Deposits",
  summary: "Get a deposit",
  description: "`expand[]=customer` also needs `customers:read`, and `expand[]=journal_entry` needs `ledger:read`.",
  access: { permission: "deposits:read" },
  request: { params: z.strictObject({ id: publicId("dep") }), query: z.strictObject({ ...depositExpand }) },
  response: { status: 200, description: "The deposit.", schema: DepositSchema },
  errors: ["resource_not_found"],
});

export const DepositTotalSchema = z
  .object({
    object: z.literal("deposit_total"),
    asset: AssetRefSchema,
    status: z.enum(DEPOSIT_STATUSES),
    interval_start: timestamp.nullable().meta({
      description: "Start of the hour or day (UTC) this total covers. Null without `interval`.",
    }),
    count: z.number().int().min(1).meta({ description: "How many deposits." }),
    amount: rawAmount.meta({ description: "Their exact sum, in raw integer units of the asset, as a string." }),
    amount_formatted: formattedAmount,
  })
  .meta({ id: "DepositTotal", description: "The number and sum of deposits in one asset and status." });

export const DepositTotalListSchema = z.object({ object: z.literal("list"), data: z.array(DepositTotalSchema) }).meta({
  id: "DepositTotalList",
  description: "One total per asset and status that has deposits in the period, or in each `interval` of it.",
});

/** The longest period one split request may cover: a month of hours, or a year of days. */
export const DEPOSIT_TOTAL_MAX_DAYS = { hour: 32, day: 367 } as const;

const totalsRange = timeRangeQuery("created", "deposits");

export const listDepositTotals = defineRoute({
  operationId: "listDepositTotals",
  method: "get",
  path: "/v1/deposit-totals",
  tag: "Deposits",
  summary: "Total deposits in a period",
  description:
    "The number and exact sum of deposits recorded in a period, per asset and status, ordered by asset symbol. Assets are never added together. Not paginated. These are flows, not balances: use `/v1/balances` for what a destination holds. With `interval`, one total per hour or day in UTC, oldest first; an hour or day without deposits is left out. The period may then span at most 32 days (`hour`) or 367 days (`day`).",
  access: { permission: "deposits:read" },
  request: {
    query: z.strictObject({
      "created[gte]": totalsRange["created[gte]"].unwrap().meta({
        description: "Required. Only deposits created at or after this time (RFC 3339).",
      }),
      "created[lt]": totalsRange["created[lt]"],
      destination: publicId("dst").optional().meta({ description: "Only deposits to this destination." }),
      interval: z.enum(["hour", "day"]).optional().meta({
        description: "Split the totals by hour or day (UTC), for example for a chart.",
      }),
    }),
  },
  response: { status: 200, description: "The totals.", schema: DepositTotalListSchema },
});
