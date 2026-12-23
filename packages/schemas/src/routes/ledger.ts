// The double-entry ledger, read-only (P5-T10, ledger-and-reconciliation.md): journal entries with
// their postings, and balances summed from postings. Nothing here changes the ledger; corrections
// are new entries (Beta).
import { z } from "zod";
import {
  AssetRefSchema,
  createdRangeQuery,
  formattedAmount,
  ledgerQuery,
  ledgerRangeQuery,
  listOf,
  paginationQuery,
  publicId,
  signedRawAmount,
  timestamp,
} from "../contract/common.js";
import { defineRoute } from "../contract/route.js";

export const JOURNAL_ENTRY_TYPES = [
  "deposit_credit",
  "deposit_suspense",
  "outflow_detected",
  "internal_transfer",
  "manual_attribution",
  "outflow_classification",
  "outflow_classification_treasury",
  "reversal",
] as const;

export const LEDGER_ACCOUNT_TYPES = [
  "vault_holdings",
  "customer_liability",
  "suspense",
  "unclassified_outflow",
  "treasury_out",
  "adjustments",
] as const;

const PostingSchema = z
  .object({
    account: z.object({
      id: publicId("acct"),
      type: z.enum(LEDGER_ACCOUNT_TYPES),
      destination: publicId("dst").nullable().meta({ description: "Set for a destination's accounts." }),
      customer: publicId("cus").nullable().meta({ description: "Set for a customer's liability account." }),
    }),
    asset: AssetRefSchema,
    amount: signedRawAmount.meta({ description: "Positive: debit. Negative: credit." }),
    amount_formatted: formattedAmount,
  })
  .meta({ id: "Posting", description: "One side of a journal entry." });

export const JournalEntrySchema = z
  .object({
    id: publicId("je"),
    object: z.literal("journal_entry"),
    environment: z.enum(["testnet", "mainnet"]),
    type: z.enum(JOURNAL_ENTRY_TYPES),
    source: z
      .object({
        type: z.enum(["deposit", "outflow"]),
        id: z.string().meta({ examples: ["dep_01jfzq3v8se6fa5gq2k1v0m3xd"] }),
      })
      .meta({ description: "What caused the entry." }),
    ledger: z.number().int().meta({ description: "The chain ledger of the event behind the entry." }),
    actor: z
      .object({
        type: z.enum(["system", "user", "api_key"]),
        id: z.string().nullable().meta({ description: "`usr_…` or `key_…`; null for the system." }),
      })
      .meta({ description: "Who posted it. Entries from chain events are always posted by the system." }),
    reason: z.string().nullable(),
    reverses: publicId("je").nullable().meta({ description: "The entry this one reverses." }),
    postings: z.array(PostingSchema).meta({ description: "At least two; they sum to zero per asset." }),
    created_at: timestamp,
  })
  .meta({
    id: "JournalEntry",
    description: "One business event in the double-entry ledger. Immutable: corrections are new entries.",
  });

export const JournalEntryListSchema = listOf(JournalEntrySchema, "JournalEntryList");

export const listJournalEntries = defineRoute({
  operationId: "listJournalEntries",
  method: "get",
  path: "/v1/ledger/entries",
  tag: "Ledger",
  summary: "List journal entries",
  description: "Newest first, each with its postings.",
  access: { permission: "ledger:read" },
  request: {
    query: z.strictObject({
      ...paginationQuery("je"),
      type: z.enum(JOURNAL_ENTRY_TYPES).optional().meta({ description: "Only entries of this type." }),
      deposit: publicId("dep").optional().meta({ description: "Only the entries of this deposit." }),
      outflow: publicId("out").optional().meta({ description: "Only the entries of this outflow." }),
      ...createdRangeQuery(),
      ...ledgerRangeQuery(),
    }),
  },
  response: { status: 200, description: "A page of journal entries.", schema: JournalEntryListSchema },
});

export const getJournalEntry = defineRoute({
  operationId: "getJournalEntry",
  method: "get",
  path: "/v1/ledger/entries/{id}",
  tag: "Ledger",
  summary: "Get a journal entry",
  access: { permission: "ledger:read" },
  request: { params: z.strictObject({ id: publicId("je") }) },
  response: { status: 200, description: "The journal entry with its postings.", schema: JournalEntrySchema },
  errors: ["resource_not_found"],
});

const MoneySchema = z.object({ amount: signedRawAmount, amount_formatted: formattedAmount });

const asOfLedger = z
  .number()
  .int()
  .nullable()
  .meta({ description: "The `as_of_ledger` you asked for; null for the current balance." });

const asOfLedgerQuery = ledgerQuery
  .optional()
  .meta({ description: "Count only postings up to and including this ledger." });

export const DestinationBalanceSchema = z
  .object({
    object: z.literal("destination_balance"),
    destination: publicId("dst"),
    asset: AssetRefSchema,
    holdings: MoneySchema.meta({
      description: "What the destination holds according to the ledger: deposits in, minus outflows.",
    }),
    suspense: MoneySchema.meta({ description: "Deposits that could not be attributed to a customer yet." }),
    unclassified_outflow: MoneySchema.meta({ description: "Outflows you have not explained yet." }),
    as_of_ledger: asOfLedger,
  })
  .meta({
    id: "DestinationBalance",
    description:
      "Ledger balances of one destination and asset, summed from postings. Compare `holdings` with the chain through a reconciliation run.",
  });

export const DestinationBalanceListSchema = z
  .object({ object: z.literal("list"), data: z.array(DestinationBalanceSchema) })
  .meta({ id: "DestinationBalanceList", description: "Every destination and asset with ledger activity." });

export const listBalances = defineRoute({
  operationId: "listBalances",
  method: "get",
  path: "/v1/balances",
  tag: "Ledger",
  summary: "List destination balances",
  description:
    "One item per destination and asset that has ledger accounts, ordered by destination. Not paginated: there is one item per allow-listed asset that has seen a movement.",
  access: { permission: "balances:read" },
  request: {
    query: z.strictObject({
      destination: publicId("dst").optional().meta({ description: "Only this destination." }),
      asset: publicId("ast").optional().meta({ description: "Only this asset." }),
      as_of_ledger: asOfLedgerQuery,
    }),
  },
  response: { status: 200, description: "The balances.", schema: DestinationBalanceListSchema },
});

export const CustomerBalanceSchema = z
  .object({
    object: z.literal("balance"),
    customer: publicId("cus"),
    asset: AssetRefSchema,
    amount: signedRawAmount.meta({
      description: "What you owe the customer in this asset according to the ledger (credited deposits).",
    }),
    amount_formatted: formattedAmount,
    as_of_ledger: asOfLedger,
  })
  .meta({ id: "Balance", description: "A customer's ledger balance in one asset, summed from postings." });

export const CustomerBalanceListSchema = z
  .object({ object: z.literal("list"), data: z.array(CustomerBalanceSchema) })
  .meta({ id: "BalanceList", description: "One balance per asset the customer has received." });

export const listCustomerBalances = defineRoute({
  operationId: "listCustomerBalances",
  method: "get",
  path: "/v1/customers/{id}/balances",
  tag: "Ledger",
  summary: "List a customer's balances",
  description: "One balance per asset the customer has ever been credited in, ordered by asset. Not paginated.",
  access: { permission: "balances:read" },
  request: {
    params: z.strictObject({ id: publicId("cus") }),
    query: z.strictObject({ as_of_ledger: asOfLedgerQuery }),
  },
  response: { status: 200, description: "The customer's balances.", schema: CustomerBalanceListSchema },
  errors: ["resource_not_found"],
});
