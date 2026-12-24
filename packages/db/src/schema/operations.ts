// Exceptions and reconciliation (data-model.md §4.7–4.8, ledger-and-reconciliation.md §6).
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, jsonObject, primaryId, rawAmountColumn, tenantColumns, timestamptz } from "./columns.js";
import { deposits } from "./deposits.js";
import { assets, destinationAssets, destinations } from "./destinations.js";
import {
  actorType,
  exceptionAction,
  exceptionSeverity,
  exceptionStatus,
  exceptionType,
  reconciliationItemStatus,
  reconciliationRunStatus,
} from "./enums.js";
import { organizations } from "./organizations.js";

/** Something a person must look at: never silently dropped (FR-EXC-1). */
export const exceptions = pgTable(
  "exceptions",
  {
    id: primaryId(),
    ...tenantColumns(),
    type: exceptionType("type").notNull(),
    severity: exceptionSeverity("severity").notNull(),
    status: exceptionStatus("status").notNull().default("open"),
    /** What it is about, e.g. ('deposit', <id>); absent for things like an indexer gap. */
    subjectType: text("subject_type"),
    subjectId: uuid("subject_id"),
    title: text("title").notNull(),
    details: jsonObject("details"),
    /** Repeats of the same problem update one open exception instead of creating thousands (T-D3). */
    dedupeKey: text("dedupe_key").notNull(),
    openedAt: timestamptz("opened_at").notNull().defaultNow(),
    resolvedAt: timestamptz("resolved_at"),
    resolvedBy: uuid("resolved_by"),
    resolutionNote: text("resolution_note"),
  },
  (t) => [
    foreignKey({ name: "exceptions_org_fk", columns: [t.orgId], foreignColumns: [organizations.id] }),
    uniqueIndex("exceptions_dedupe_unique")
      .on(t.orgId, t.environment, t.dedupeKey)
      .where(sql`${t.status} IN ('open', 'investigating')`),
    // Tenant list index, and target of tenant-safe foreign keys (org and environment must match).
    unique("exceptions_tenant_id_unique").on(t.orgId, t.environment, t.id),
    index("exceptions_open_idx").on(t.orgId, t.environment, t.id).where(sql`${t.status} IN ('open', 'investigating')`),
    index("exceptions_subject_idx").on(t.subjectType, t.subjectId),
    check("exceptions_subject_check", sql`(${t.subjectType} IS NULL) = (${t.subjectId} IS NULL)`),
    check("exceptions_title_check", sql`${t.title} ~ '[^[:space:]]'`),
    check("exceptions_dedupe_key_check", sql`char_length(${t.dedupeKey}) BETWEEN 1 AND 255`),
    check("exceptions_details_check", sql`jsonb_typeof(${t.details}) = 'object'`),
    // Closing an exception records when and why (the resolution trail).
    check(
      "exceptions_resolution_check",
      sql`(${t.status} IN ('resolved', 'dismissed')) = (${t.resolvedAt} IS NOT NULL)
        AND (${t.resolvedAt} IS NULL OR coalesce(${t.resolutionNote}, '') ~ '[^[:space:]]')`,
    ),
  ],
);

/** The exception's trail. Append-only. */
export const exceptionEvents = pgTable(
  "exception_events",
  {
    id: primaryId(),
    ...tenantColumns(),
    exceptionId: uuid("exception_id").notNull(),
    actorType: actorType("actor_type").notNull(),
    actorId: uuid("actor_id"),
    action: exceptionAction("action").notNull(),
    /** The new status, for `status_changed`. */
    status: exceptionStatus("status"),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: "exception_events_exception_fk",
      columns: [t.orgId, t.environment, t.exceptionId],
      foreignColumns: [exceptions.orgId, exceptions.environment, exceptions.id],
    }),
    index("exception_events_exception_idx").on(t.exceptionId, t.id),
    check("exception_events_actor_check", sql`(${t.actorType} = 'system') = (${t.actorId} IS NULL)`),
    check("exception_events_status_check", sql`(${t.action} = 'status_changed') = (${t.status} IS NOT NULL)`),
    check(
      "exception_events_note_check",
      sql`${t.action} <> 'commented' OR (${t.note} IS NOT NULL AND ${t.note} ~ '[^[:space:]]')`,
    ),
  ],
);

/**
 * The deposits a collective exception stands for (a flood, T-D3): each unmatched deposit that did not
 * get an exception of its own is linked to the one that collected it. Append-only.
 */
export const exceptionDeposits = pgTable(
  "exception_deposits",
  {
    /** A deposit is collected once, by one exception. */
    depositId: uuid("deposit_id").primaryKey(),
    ...tenantColumns(),
    exceptionId: uuid("exception_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: "exception_deposits_deposit_fk",
      columns: [t.orgId, t.environment, t.depositId],
      foreignColumns: [deposits.orgId, deposits.environment, deposits.id],
    }),
    foreignKey({
      name: "exception_deposits_exception_fk",
      columns: [t.orgId, t.environment, t.exceptionId],
      foreignColumns: [exceptions.orgId, exceptions.environment, exceptions.id],
    }),
    index("exception_deposits_exception_idx").on(t.exceptionId, t.depositId),
  ],
);

/** Why a run ended without a result. */
export const RECONCILIATION_STATUS_REASONS = [
  /** incomplete: the indexer did not reach the snapshot ledger in time. */
  "indexer_behind",
  /** incomplete: the indexer is halted before the snapshot ledger; an operator must act. */
  "indexer_halted",
  /** failed: a balance could not be read from the network. */
  "balance_unreadable",
  /** failed: the scope names no destination and asset. */
  "nothing_to_reconcile",
  /** failed: it stopped unexpectedly, several times. */
  "internal_error",
] as const;
export type ReconciliationStatusReason = (typeof RECONCILIATION_STATUS_REASONS)[number];

/**
 * One reconciliation: on-chain balances against the ledger. Frozen once finished. A running row is
 * also the worker's job: claimed with a lease, so a run whose worker died is taken over.
 */
export const reconciliationRuns = pgTable(
  "reconciliation_runs",
  {
    id: primaryId(),
    ...tenantColumns(),
    requestedByType: actorType("requested_by_type").notNull(),
    requestedBy: uuid("requested_by"),
    /** Destination and asset IDs the run covers. */
    scope: jsonObject("scope"),
    /** The highest ledger a balance was read at; each item has its own. */
    snapshotLedger: integer("snapshot_ledger"),
    status: reconciliationRunStatus("status").notNull().default("running"),
    statusReason: text("status_reason").$type<ReconciliationStatusReason>(),
    /** How often a worker claimed it. Also the fence: only the latest claim may finish the run. */
    attempts: integer("attempts").notNull().default(0),
    /** Until when the claim holds; null when nobody works on it. */
    leaseExpiresAt: timestamptz("lease_expires_at"),
    startedAt: timestamptz("started_at").notNull().defaultNow(),
    finishedAt: timestamptz("finished_at"),
  },
  (t) => [
    foreignKey({ name: "reconciliation_runs_org_fk", columns: [t.orgId], foreignColumns: [organizations.id] }),
    // Tenant list index, and target of tenant-safe foreign keys (org and environment must match).
    unique("reconciliation_runs_tenant_id_unique").on(t.orgId, t.environment, t.id),
    check(
      "reconciliation_runs_requested_by_check",
      sql`(${t.requestedByType} = 'system') = (${t.requestedBy} IS NULL)`,
    ),
    check("reconciliation_runs_scope_check", sql`jsonb_typeof(${t.scope}) = 'object'`),
    check("reconciliation_runs_snapshot_check", sql`${t.snapshotLedger} IS NULL OR ${t.snapshotLedger} >= 1`),
    check(
      "reconciliation_runs_finished_check",
      sql`(${t.status} = 'running') = (${t.finishedAt} IS NULL)
        AND (${t.status} IN ('running', 'failed', 'incomplete') OR ${t.snapshotLedger} IS NOT NULL)`,
    ),
    check(
      "reconciliation_runs_status_reason_check",
      sql`(${t.status} IN ('incomplete', 'failed')) = (${t.statusReason} IS NOT NULL)
        AND (${t.statusReason} IS NULL OR ${t.statusReason} IN (${sql.raw(
          RECONCILIATION_STATUS_REASONS.map((reason) => `'${reason}'`).join(", "),
        )}))`,
    ),
    check(
      "reconciliation_runs_lease_check",
      sql`${t.attempts} >= 0 AND (${t.leaseExpiresAt} IS NULL OR ${t.status} = 'running')`,
    ),
    // The worker's queue.
    index("reconciliation_runs_queue_idx").on(t.environment, t.id).where(sql`${t.status} = 'running'`),
  ],
);

/**
 * R1 for one destination and asset in a run: the on-chain balance against the destination's
 * vault_holdings account. `diff` and `status` are computed by the database, so a run cannot report
 * "matched" for numbers that differ. Balances are signed sums of postings (credits are negative),
 * as in ledger-and-reconciliation.md §2.
 */
export const reconciliationItems = pgTable(
  "reconciliation_items",
  {
    id: primaryId(),
    ...tenantColumns(),
    runId: uuid("run_id").notNull(),
    destinationId: uuid("destination_id").notNull(),
    assetId: uuid("asset_id").notNull(),
    snapshotLedger: integer("snapshot_ledger").notNull(),
    onchainBalance: rawAmountColumn("onchain_balance").notNull(),
    ledgerVaultBalance: rawAmountColumn("ledger_vault_balance").notNull(),
    diff: rawAmountColumn("diff").notNull().generatedAlwaysAs(sql`onchain_balance - ledger_vault_balance`),
    /** The destination's suspense and unclassified_outflow balances, for the R3 flags. */
    suspenseTotal: rawAmountColumn("suspense_total").notNull(),
    unclassifiedOutflowTotal: rawAmountColumn("unclassified_outflow_total").notNull(),
    sanityFlags: text("sanity_flags").array().notNull().default(sql`'{}'::text[]`),
    /** Tolerance is zero: integer units must match exactly (ledger-and-reconciliation.md §6.2). */
    status: reconciliationItemStatus("status")
      .notNull()
      .generatedAlwaysAs(
        sql`CASE WHEN onchain_balance = ledger_vault_balance
          THEN 'matched'::public.reconciliation_item_status
          ELSE 'discrepancy'::public.reconciliation_item_status END`,
      ),
    /** The exception that tells people about a discrepancy; null exactly when the item matches. */
    exceptionId: uuid("exception_id"),
  },
  (t) => [
    foreignKey({
      name: "reconciliation_items_run_fk",
      columns: [t.orgId, t.environment, t.runId],
      foreignColumns: [reconciliationRuns.orgId, reconciliationRuns.environment, reconciliationRuns.id],
    }),
    // The destination belongs to the item's tenant; with the next key, the asset is allow-listed for it.
    foreignKey({
      name: "reconciliation_items_destination_fk",
      columns: [t.orgId, t.environment, t.destinationId],
      foreignColumns: [destinations.orgId, destinations.environment, destinations.id],
    }),
    foreignKey({
      name: "reconciliation_items_allowed_asset_fk",
      columns: [t.destinationId, t.assetId],
      foreignColumns: [destinationAssets.destinationId, destinationAssets.assetId],
    }),
    unique("reconciliation_items_scope_unique").on(t.runId, t.destinationId, t.assetId),
    index("reconciliation_items_tenant_idx").on(t.orgId, t.environment, t.id),
    check("reconciliation_items_snapshot_check", sql`${t.snapshotLedger} >= 1`),
    check("reconciliation_items_onchain_check", sql`${t.onchainBalance} >= 0`),
    foreignKey({
      name: "reconciliation_items_exception_fk",
      columns: [t.orgId, t.environment, t.exceptionId],
      foreignColumns: [exceptions.orgId, exceptions.environment, exceptions.id],
    }),
    // A discrepancy cannot be stored without its exception (FR-REC-3).
    check(
      "reconciliation_items_exception_check",
      sql`(${t.exceptionId} IS NULL) = (${t.onchainBalance} = ${t.ledgerVaultBalance})`,
    ),
  ],
);

/**
 * R2 and the asset-wide R3 flags for one asset in a run. The totals are signed sums of every
 * account of that asset in the tenant, up to the snapshot ledger. The accounting identity holds
 * when they sum to zero; the database computes it, so it cannot be stored wrong. It is checked per
 * asset, not per destination, because customer liability accounts are shared by all destinations.
 */
export const reconciliationAssetChecks = pgTable(
  "reconciliation_asset_checks",
  {
    id: primaryId(),
    ...tenantColumns(),
    runId: uuid("run_id").notNull(),
    assetId: uuid("asset_id").notNull(),
    snapshotLedger: integer("snapshot_ledger").notNull(),
    vaultHoldingsTotal: rawAmountColumn("vault_holdings_total").notNull(),
    customerLiabilityTotal: rawAmountColumn("customer_liability_total").notNull(),
    suspenseTotal: rawAmountColumn("suspense_total").notNull(),
    unclassifiedOutflowTotal: rawAmountColumn("unclassified_outflow_total").notNull(),
    treasuryOutTotal: rawAmountColumn("treasury_out_total").notNull(),
    adjustmentsTotal: rawAmountColumn("adjustments_total").notNull(),
    /** R2: zero when the identity holds. */
    identityImbalance: rawAmountColumn("identity_imbalance")
      .notNull()
      .generatedAlwaysAs(
        sql`vault_holdings_total + customer_liability_total + suspense_total + unclassified_outflow_total
          + treasury_out_total + adjustments_total`,
      ),
    identityOk: boolean("identity_ok")
      .notNull()
      .generatedAlwaysAs(
        sql`vault_holdings_total + customer_liability_total + suspense_total + unclassified_outflow_total
          + treasury_out_total + adjustments_total = 0`,
      ),
    /** customer_debit_balance, suspense_aged, unclassified_outflow_aged (R3; they do not change the status). */
    sanityFlags: text("sanity_flags").array().notNull().default(sql`'{}'::text[]`),
    /** The exception for a broken identity; null exactly when it holds. */
    exceptionId: uuid("exception_id"),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: "reconciliation_asset_checks_run_fk",
      columns: [t.orgId, t.environment, t.runId],
      foreignColumns: [reconciliationRuns.orgId, reconciliationRuns.environment, reconciliationRuns.id],
    }),
    foreignKey({ name: "reconciliation_asset_checks_asset_fk", columns: [t.assetId], foreignColumns: [assets.id] }),
    unique("reconciliation_asset_checks_scope_unique").on(t.runId, t.assetId),
    index("reconciliation_asset_checks_tenant_idx").on(t.orgId, t.environment, t.id),
    check("reconciliation_asset_checks_snapshot_check", sql`${t.snapshotLedger} >= 1`),
    foreignKey({
      name: "reconciliation_asset_checks_exception_fk",
      columns: [t.orgId, t.environment, t.exceptionId],
      foreignColumns: [exceptions.orgId, exceptions.environment, exceptions.id],
    }),
    check("reconciliation_asset_checks_exception_check", sql`(${t.exceptionId} IS NULL) = ${t.identityOk}`),
  ],
);
