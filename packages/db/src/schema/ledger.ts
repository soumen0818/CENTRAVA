// The double-entry ledger (data-model.md §4.6, ledger-and-reconciliation.md). Rows are never updated
// or deleted. Triggers in migration 0007 enforce balance and immutability.
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  smallint,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, primaryId, rawAmountColumn, tenantColumns } from "./columns.js";
import { customers } from "./customers.js";
import { assets, destinationAssets, destinations } from "./destinations.js";
import { actorType, journalEntryType, ledgerAccountType, normalBalance } from "./enums.js";
import { organizations } from "./organizations.js";

/** Where value sits, per tenant and asset. Created at the first posting that needs it. */
export const ledgerAccounts = pgTable(
  "ledger_accounts",
  {
    id: primaryId(),
    ...tenantColumns(),
    assetId: uuid("asset_id").notNull(),
    type: ledgerAccountType("type").notNull(),
    destinationId: uuid("destination_id"),
    customerId: uuid("customer_id"),
    normalBalance: normalBalance("normal_balance").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({ name: "ledger_accounts_org_fk", columns: [t.orgId], foreignColumns: [organizations.id] }),
    foreignKey({ name: "ledger_accounts_asset_fk", columns: [t.assetId], foreignColumns: [assets.id] }),
    foreignKey({
      name: "ledger_accounts_destination_fk",
      columns: [t.orgId, t.environment, t.destinationId],
      foreignColumns: [destinations.orgId, destinations.environment, destinations.id],
    }),
    // A destination only has accounts for assets on its allow-list.
    foreignKey({
      name: "ledger_accounts_allowed_asset_fk",
      columns: [t.destinationId, t.assetId],
      foreignColumns: [destinationAssets.destinationId, destinationAssets.assetId],
    }),
    foreignKey({
      name: "ledger_accounts_customer_fk",
      columns: [t.orgId, t.environment, t.customerId],
      foreignColumns: [customers.orgId, customers.environment, customers.id],
    }),
    // One account per scope. NULLs count as equal, so an account without a customer is unique too.
    unique("ledger_accounts_scope_unique")
      .on(t.orgId, t.environment, t.assetId, t.type, t.destinationId, t.customerId)
      .nullsNotDistinct(),
    // The accounts of destinations, a handful among one liability account per customer.
    index("ledger_accounts_not_customer_idx")
      .on(t.orgId, t.environment, t.type, t.id)
      .where(sql`${t.type} <> 'customer_liability'`),
    // Target of ledger_postings_account_fk.
    unique("ledger_accounts_tenant_id_asset_unique").on(t.orgId, t.environment, t.id, t.assetId),
    // Which scope and normal side each type has (ledger-and-reconciliation.md §2).
    check(
      "ledger_accounts_type_check",
      sql`CASE ${t.type}
        WHEN 'vault_holdings' THEN ${t.destinationId} IS NOT NULL AND ${t.customerId} IS NULL AND ${t.normalBalance} = 'debit'
        WHEN 'customer_liability' THEN ${t.destinationId} IS NULL AND ${t.customerId} IS NOT NULL AND ${t.normalBalance} = 'credit'
        WHEN 'suspense' THEN ${t.destinationId} IS NOT NULL AND ${t.customerId} IS NULL AND ${t.normalBalance} = 'credit'
        WHEN 'unclassified_outflow' THEN ${t.destinationId} IS NOT NULL AND ${t.customerId} IS NULL AND ${t.normalBalance} = 'debit'
        WHEN 'treasury_out' THEN ${t.destinationId} IS NULL AND ${t.customerId} IS NULL AND ${t.normalBalance} = 'debit'
        WHEN 'adjustments' THEN ${t.destinationId} IS NULL AND ${t.customerId} IS NULL
        ELSE false
      END`,
    ),
  ],
);

/** Entry types that record something that happened on chain. They are written only by the system. */
const isChainDerived = (type: AnyPgColumn) =>
  sql`${type} IN ('deposit_credit', 'deposit_suspense', 'outflow_detected', 'internal_transfer')`;

/** One business event in the ledger. Its postings must sum to zero per asset. */
export const journalEntries = pgTable(
  "journal_entries",
  {
    id: primaryId(),
    ...tenantColumns(),
    type: journalEntryType("type").notNull(),
    /** What caused the entry, e.g. ('deposit', <deposit id>). */
    sourceType: text("source_type").notNull(),
    sourceId: uuid("source_id").notNull(),
    /** Chain ledger of the event; for manual entries, the latest processed ledger. */
    ledgerSeq: integer("ledger_seq").notNull(),
    /** How many postings the entry has. Checked at commit, so nobody can add postings later. */
    postingCount: smallint("posting_count").notNull(),
    actorType: actorType("actor_type").notNull(),
    actorId: uuid("actor_id"),
    reason: text("reason"),
    approvedBy: uuid("approved_by"),
    reversesEntryId: uuid("reverses_entry_id"),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({ name: "journal_entries_org_fk", columns: [t.orgId], foreignColumns: [organizations.id] }),
    foreignKey({
      name: "journal_entries_reverses_fk",
      columns: [t.orgId, t.environment, t.reversesEntryId],
      foreignColumns: [t.orgId, t.environment, t.id],
    }),
    // One source event has one original entry, however often it is replayed.
    uniqueIndex("journal_entries_source_unique").on(t.sourceType, t.sourceId).where(isChainDerived(t.type)),
    // Every entry of one deposit or outflow, corrections included.
    index("journal_entries_source_idx").on(t.sourceId),
    // The rare entry types, for the ledger's type filter; deposit credits fill any page at once.
    index("journal_entries_rare_type_idx").on(t.orgId, t.environment, t.id).where(sql`${t.type} <> 'deposit_credit'`),
    // An entry can be reversed once.
    unique("journal_entries_reverses_unique").on(t.reversesEntryId),
    // Tenant list index, and target of tenant-safe foreign keys (org and environment must match).
    unique("journal_entries_tenant_id_unique").on(t.orgId, t.environment, t.id),
    // Target of ledger_postings_entry_fk.
    unique("journal_entries_tenant_id_ledger_unique").on(t.orgId, t.environment, t.id, t.ledgerSeq),
    check("journal_entries_ledger_seq_check", sql`${t.ledgerSeq} >= 1`),
    check("journal_entries_posting_count_check", sql`${t.postingCount} >= 2`),
    check(
      "journal_entries_source_check",
      sql`CASE ${t.type}
        WHEN 'deposit_credit' THEN ${t.sourceType} = 'deposit'
        WHEN 'deposit_suspense' THEN ${t.sourceType} = 'deposit'
        WHEN 'outflow_detected' THEN ${t.sourceType} = 'outflow'
        ELSE ${t.sourceType} <> ''
      END`,
    ),
    check("journal_entries_actor_check", sql`(${t.actorType} = 'system') = (${t.actorId} IS NULL)`),
    check(
      "journal_entries_chain_derived_check",
      sql`NOT (${isChainDerived(t.type)}) OR (${t.actorType} = 'system' AND ${t.approvedBy} IS NULL)`,
    ),
    check("journal_entries_reversal_check", sql`(${t.type} = 'reversal') = (${t.reversesEntryId} IS NOT NULL)`),
    // Corrections by people must say why (FR-LED-6, FR-LED-8).
    check(
      "journal_entries_reason_check",
      sql`${t.type} NOT IN ('manual_attribution', 'reversal')
        OR (${t.reason} IS NOT NULL AND ${t.reason} ~ '[^[:space:]]')`,
    ),
  ],
);

/** One side of an entry: positive = debit, negative = credit. */
export const ledgerPostings = pgTable(
  "ledger_postings",
  {
    id: primaryId(),
    ...tenantColumns(),
    journalEntryId: uuid("journal_entry_id").notNull(),
    accountId: uuid("account_id").notNull(),
    assetId: uuid("asset_id").notNull(),
    amount: rawAmountColumn("amount").notNull(),
    /** Copied from the entry (the foreign key checks it), so balances "as of ledger L" need one table. */
    ledgerSeq: integer("ledger_seq").notNull(),
  },
  (t) => [
    foreignKey({
      name: "ledger_postings_entry_fk",
      columns: [t.orgId, t.environment, t.journalEntryId, t.ledgerSeq],
      foreignColumns: [journalEntries.orgId, journalEntries.environment, journalEntries.id, journalEntries.ledgerSeq],
    }),
    // The account must be the tenant's own and hold the same asset.
    foreignKey({
      name: "ledger_postings_account_fk",
      columns: [t.orgId, t.environment, t.accountId, t.assetId],
      foreignColumns: [ledgerAccounts.orgId, ledgerAccounts.environment, ledgerAccounts.id, ledgerAccounts.assetId],
    }),
    // Balances are read from this index alone. The tenant comes first so that its RLS policy is part
    // of the search: as a filter it would be checked again for every posting, four times slower.
    // (Drizzle cannot express it: the real index, in migration 0039, also has INCLUDE (amount).)
    index("ledger_postings_balance_idx").on(t.orgId, t.environment, t.accountId, t.ledgerSeq),
    index("ledger_postings_entry_idx").on(t.journalEntryId),
    index("ledger_postings_tenant_idx").on(t.orgId, t.environment, t.id),
    check(
      "ledger_postings_amount_check",
      sql`${t.amount} <> 0
        AND ${t.amount} BETWEEN -170141183460469231731687303715884105728 AND 170141183460469231731687303715884105727`,
    ),
  ],
);
