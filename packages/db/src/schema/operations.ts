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
import { destinationAssets } from "./destinations.js";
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

/** One reconciliation: on-chain balances against the ledger at one ledger. Frozen once finished. */
export const reconciliationRuns = pgTable(
  "reconciliation_runs",
  {
    id: primaryId(),
    ...tenantColumns(),
    requestedByType: actorType("requested_by_type").notNull(),
    requestedBy: uuid("requested_by"),
    /** Destination and asset IDs the run covers. */
    scope: jsonObject("scope"),
    snapshotLedger: integer("snapshot_ledger"),
    status: reconciliationRunStatus("status").notNull().default("running"),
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
  ],
);

/**
 * One destination and asset in a run. `diff`, `identity_ok` and `status` are computed by the
 * database from the stored balances, so a run cannot report "matched" for numbers that differ.
 * The totals are signed sums of postings (credits are negative), as in ledger-and-reconciliation.md §2.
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
    customerLiabilityTotal: rawAmountColumn("customer_liability_total").notNull(),
    suspenseTotal: rawAmountColumn("suspense_total").notNull(),
    unclassifiedOutflowTotal: rawAmountColumn("unclassified_outflow_total").notNull(),
    /** R2: vault_holdings = −(Σ customer_liability + suspense) − unclassified_outflow. */
    identityOk: boolean("identity_ok")
      .notNull()
      .generatedAlwaysAs(
        sql`ledger_vault_balance = -(customer_liability_total + suspense_total) - unclassified_outflow_total`,
      ),
    sanityFlags: text("sanity_flags").array().notNull().default(sql`'{}'::text[]`),
    /** Tolerance is zero: integer units must match exactly (ledger-and-reconciliation.md §6.2). */
    status: reconciliationItemStatus("status")
      .notNull()
      .generatedAlwaysAs(
        sql`CASE WHEN onchain_balance = ledger_vault_balance
          AND ledger_vault_balance = -(customer_liability_total + suspense_total) - unclassified_outflow_total
          THEN 'matched'::public.reconciliation_item_status
          ELSE 'discrepancy'::public.reconciliation_item_status END`,
      ),
  },
  (t) => [
    foreignKey({
      name: "reconciliation_items_run_fk",
      columns: [t.orgId, t.environment, t.runId],
      foreignColumns: [reconciliationRuns.orgId, reconciliationRuns.environment, reconciliationRuns.id],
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
  ],
);
