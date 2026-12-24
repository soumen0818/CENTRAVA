// Reconciliation runs (P8-T03, ledger-and-reconciliation.md §6): start one, follow it, read what it
// found. The API only records the request; the worker compares and stores the results. The object
// without `items` and `asset_checks` is the `data.object` of `reconciliation.completed`.
import { z } from "zod";
import {
  AssetRefSchema,
  formattedAmount,
  listOf,
  paginationQuery,
  publicId,
  rawAmount,
  repeatableQuery,
  signedRawAmount,
  timeRangeQuery,
  timestamp,
} from "../contract/common.js";
import { defineRoute } from "../contract/route.js";

export const RECONCILIATION_RUN_STATUSES = ["running", "matched", "discrepancy", "incomplete", "failed"] as const;
export const RECONCILIATION_STATUS_REASONS = [
  "indexer_behind",
  "indexer_halted",
  "balance_unreadable",
  "nothing_to_reconcile",
  "internal_error",
] as const;

/** Runs in progress per organization and environment. */
export const MAX_RUNNING_RECONCILIATIONS = 5;
/** Destinations, and assets, one request can name. */
export const MAX_RECONCILIATION_SCOPE = 100;

const signedMoney = z.object({ amount: signedRawAmount, amount_formatted: formattedAmount });

const runFields = {
  id: publicId("rec"),
  object: z.literal("reconciliation_run"),
  environment: z.enum(["testnet", "mainnet"]),
  status: z.enum(RECONCILIATION_RUN_STATUSES).meta({
    description:
      "`running`: waiting for a worker, or being compared. `matched`: every balance equals the ledger. `discrepancy`: something differs; each difference has an exception. `incomplete` and `failed`: nothing was compared, see `status_reason`; not a match and not a discrepancy. Every status except `running` is final.",
  }),
  status_reason: z.enum(RECONCILIATION_STATUS_REASONS).nullable().meta({
    description:
      "Why nothing was compared, for `incomplete` and `failed` runs. `indexer_behind`: Centrava had not read the network far enough within 2 minutes; try again. `indexer_halted`: reading the network is stopped until an operator acts. `balance_unreadable`: the network did not give a balance; try again. `nothing_to_reconcile`: the scope matches no destination that accepts (or held) an asset. `internal_error`: a problem in Centrava.",
  }),
  scope: z
    .object({
      destinations: z.array(publicId("dst")).nullable().meta({ description: "Null: all destinations." }),
      assets: z.array(publicId("ast")).nullable().meta({ description: "Null: all assets." }),
    })
    .meta({ description: "What the run was asked to compare." }),
  requested_by: z
    .object({
      type: z.enum(["system", "user", "api_key"]),
      id: z.string().nullable().meta({ description: "`usr_…` or `key_…`; null for the system." }),
    })
    .meta({ description: "Who started it." }),
  snapshot_ledger: z.number().int().nullable().meta({
    description: "The highest ledger a balance was read at. Each item has its own `ledger`. Null without a result.",
  }),
  summary: z
    .object({
      items: z.number().int().min(0).meta({ description: "Destination and asset pairs compared." }),
      matched: z.number().int().min(0),
      discrepancies: z.number().int().min(0),
      unbalanced_assets: z.number().int().min(0).meta({
        description:
          "Assets whose ledger accounts do not add up to zero. More than 0 also makes the run a discrepancy.",
      }),
    })
    .meta({ description: "What was found. All zero until the run has a result." }),
  started_at: timestamp,
  finished_at: timestamp.nullable(),
};

export const ReconciliationRunSchema = z.object(runFields).meta({
  id: "ReconciliationRun",
  description: "One comparison of on-chain balances with the ledger.",
});

const exceptionId = publicId("exc").nullable();

export const ReconciliationItemSchema = z
  .object({
    destination: publicId("dst"),
    asset: AssetRefSchema,
    ledger: z.number().int().meta({
      description: "The ledger the balance was read at; the ledger side counts postings up to and including it.",
    }),
    onchain_balance: z
      .object({ amount: rawAmount, amount_formatted: formattedAmount })
      .meta({ description: "What the destination holds according to the network." }),
    ledger_balance: signedMoney.meta({ description: "What it holds according to Centrava's ledger." }),
    difference: signedMoney.meta({
      description: "On-chain minus ledger. Negative: the ledger records more than the destination holds.",
    }),
    suspense: signedMoney.meta({ description: "Of the ledger balance: deposits without a customer yet." }),
    unclassified_outflow: signedMoney.meta({ description: "Outflows you have not explained yet." }),
    status: z
      .enum(["matched", "discrepancy"])
      .meta({ description: "`matched` exactly when `difference` is 0. There is no tolerance." }),
    flags: z.array(z.string()).meta({
      description:
        "Things to look at that do not change the status: `suspense_debit_balance`, `unclassified_outflow_credit_balance`.",
    }),
    exception: exceptionId.meta({ description: "The exception that reports the discrepancy; null for a match." }),
  })
  .meta({ id: "ReconciliationItem", description: "One destination and asset, compared." });

export const ReconciliationAssetCheckSchema = z
  .object({
    asset: AssetRefSchema,
    ledger: z.number().int().meta({ description: "Postings up to and including this ledger count." }),
    holdings: signedMoney.meta({ description: "All destinations' holdings." }),
    customer_liability: signedMoney.meta({ description: "What you owe your customers." }),
    suspense: signedMoney.meta({ description: "Deposits without a customer yet." }),
    unclassified_outflow: signedMoney.meta({ description: "Outflows not explained yet." }),
    treasury_out: signedMoney.meta({ description: "Outflows classified as your own." }),
    adjustments: signedMoney.meta({ description: "Adjustment accounts; positive is a debit balance." }),
    imbalance: signedMoney.meta({
      description:
        "holdings − customer_liability − suspense + unclassified_outflow + treasury_out + adjustments. Always 0 in a sound ledger.",
    }),
    balanced: z.boolean().meta({ description: "True exactly when `imbalance` is 0." }),
    flags: z.array(z.string()).meta({
      description:
        "Things to look at that do not change the status: `customer_debit_balance`, `suspense_aged` and `unclassified_outflow_aged` (older than 7 days).",
    }),
    exception: exceptionId.meta({ description: "The exception that reports the imbalance; null when balanced." }),
  })
  .meta({
    id: "ReconciliationAssetCheck",
    description:
      "Whether all of the organization's ledger accounts in one asset add up, over all destinations, whatever the scope.",
  });

export const ReconciliationRunWithResultsSchema = z
  .object({
    ...runFields,
    items: z.array(ReconciliationItemSchema).meta({ description: "Discrepancies first. Empty without a result." }),
    asset_checks: z
      .array(ReconciliationAssetCheckSchema)
      .meta({ description: "One per asset compared. Empty without a result." }),
  })
  .meta({ id: "ReconciliationRunWithResults", description: "A reconciliation run with everything it compared." });

export const ReconciliationRunListSchema = listOf(ReconciliationRunSchema, "ReconciliationRunList");

const scopeIds = (prefix: "dst" | "ast", noun: string) =>
  z
    .array(publicId(prefix))
    .min(1)
    .max(MAX_RECONCILIATION_SCOPE)
    .optional()
    .meta({ description: `Only these ${noun} (at most ${MAX_RECONCILIATION_SCOPE}). Default: all.` });

export const createReconciliationRun = defineRoute({
  operationId: "createReconciliationRun",
  method: "post",
  path: "/v1/reconciliation-runs",
  tag: "Reconciliation",
  summary: "Start a reconciliation run",
  description: `Compares what your destinations hold on the network with the ledger. Send \`{}\` to compare everything. The run starts as \`running\` and usually finishes within seconds: get it again, or wait for the \`reconciliation.completed\` event. It never changes the ledger. At most ${MAX_RUNNING_RECONCILIATIONS} runs can be in progress per environment.`,
  access: { permission: "reconciliation:run" },
  request: {
    body: z.strictObject({
      destinations: scopeIds("dst", "destinations"),
      assets: scopeIds("ast", "assets"),
    }),
  },
  response: { status: 201, description: "The new run, in progress.", schema: ReconciliationRunSchema },
  errors: ["resource_not_found", "reconciliation_limit_reached"],
});

export const listReconciliationRuns = defineRoute({
  operationId: "listReconciliationRuns",
  method: "get",
  path: "/v1/reconciliation-runs",
  tag: "Reconciliation",
  summary: "List reconciliation runs",
  description: "Newest first, each with a summary. Get a run for its items.",
  access: { permission: "reconciliation:read" },
  request: {
    query: z.strictObject({
      ...paginationQuery("rec"),
      status: repeatableQuery(RECONCILIATION_RUN_STATUSES).meta({ description: "Only runs with these statuses." }),
      ...timeRangeQuery("started", "runs"),
    }),
  },
  response: { status: 200, description: "A page of runs.", schema: ReconciliationRunListSchema },
});

export const getReconciliationRun = defineRoute({
  operationId: "getReconciliationRun",
  method: "get",
  path: "/v1/reconciliation-runs/{id}",
  tag: "Reconciliation",
  summary: "Get a reconciliation run",
  description: "The run with every balance it compared and the check of each asset's ledger accounts.",
  access: { permission: "reconciliation:read" },
  request: { params: z.strictObject({ id: publicId("rec") }) },
  response: { status: 200, description: "The run with its results.", schema: ReconciliationRunWithResultsSchema },
  errors: ["resource_not_found"],
});
