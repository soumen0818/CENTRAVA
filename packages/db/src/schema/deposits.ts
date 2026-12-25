// Deposits and outflows: what the processor (TX2) derives from chain events (data-model.md §4.5).
import { type SQL, sql } from "drizzle-orm";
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
  uuid,
} from "drizzle-orm/pg-core";
import { chainColumns, createdAt, primaryId, rawAmountColumn, tenantColumns, timestamptz } from "./columns.js";
import { customers, depositAddresses } from "./customers.js";
import { destinationAssets, destinations } from "./destinations.js";
import {
  attributionStatus,
  chainStatus,
  outflowClassification,
  outflowKind,
  postingStatus,
  reconciliationStatus,
  routingKind,
  unmatchedReason,
} from "./enums.js";
import { chainEvents } from "./indexer.js";
import { journalEntries } from "./ledger.js";

/** What a deposit and an outflow have in common: one token movement, its evidence and its states. */
const movementColumns = () => ({
  id: primaryId(),
  ...tenantColumns(),
  ...chainColumns(),
  destinationId: uuid("destination_id").notNull(),
  chainEventId: uuid("chain_event_id").notNull(),
  txHash: text("tx_hash").notNull(),
  operationIndex: integer("operation_index").notNull(),
  eventIndex: integer("event_index").notNull(),
  ledgerSeq: integer("ledger_seq").notNull(),
  ledgerClosedAt: timestamptz("ledger_closed_at").notNull(),
  assetId: uuid("asset_id").notNull(),
  amount: rawAmountColumn("amount").notNull(),
  chainStatus: chainStatus("chain_status").notNull(),
  postingStatus: postingStatus("posting_status").notNull(),
  reconciliationStatus: reconciliationStatus("reconciliation_status").notNull().default("unreconciled"),
  /** Set when posted. */
  journalEntryId: uuid("journal_entry_id"),
  decoderVersion: smallint("decoder_version").notNull(),
  createdAt: createdAt(),
});

type MovementTable = Record<keyof ReturnType<typeof movementColumns>, AnyPgColumn>;

/** Amounts are positive i128 values: the direction is the table, never the sign. */
const positiveAmount = (amount: AnyPgColumn): SQL =>
  sql`${amount} BETWEEN 1 AND 170141183460469231731687303715884105727`;

/** The rules both tables share. `table` prefixes the constraint names. */
const movementConstraints = (table: "deposits" | "outflows", t: MovementTable) => [
  // The idempotency guard (FR-IDX-3): one row per event and destination, however often it is replayed.
  unique(`${table}_event_unique`).on(
    t.network,
    t.networkEpoch,
    t.txHash,
    t.operationIndex,
    t.eventIndex,
    t.destinationId,
  ),
  unique(`${table}_chain_event_unique`).on(t.chainEventId, t.destinationId),
  // Tenant list index, and target of tenant-safe foreign keys (org and environment must match).
  unique(`${table}_tenant_id_unique`).on(t.orgId, t.environment, t.id),
  foreignKey({
    name: `${table}_destination_fk`,
    columns: [t.orgId, t.environment, t.destinationId],
    foreignColumns: [destinations.orgId, destinations.environment, destinations.id],
  }),
  foreignKey({
    name: `${table}_destination_network_fk`,
    columns: [t.destinationId, t.network, t.networkEpoch],
    foreignColumns: [destinations.id, destinations.network, destinations.networkEpoch],
  }),
  // Fake-token defence: the asset must have been on this destination's allow-list, which only
  // accepts verified assets. Entries are disabled, never deleted, so old movements stay valid.
  foreignKey({
    name: `${table}_allowed_asset_fk`,
    columns: [t.destinationId, t.assetId],
    foreignColumns: [destinationAssets.destinationId, destinationAssets.assetId],
  }),
  foreignKey({
    name: `${table}_chain_event_fk`,
    columns: [t.chainEventId, t.network, t.networkEpoch],
    foreignColumns: [chainEvents.id, chainEvents.network, chainEvents.networkEpoch],
  }),
  // Checked at commit (DEFERRABLE, added by hand in migration 0006): TX2 inserts the deposit first,
  // because a duplicate must stop there, and the journal entry after it.
  foreignKey({
    name: `${table}_journal_entry_fk`,
    columns: [t.orgId, t.environment, t.journalEntryId],
    foreignColumns: [journalEntries.orgId, journalEntries.environment, journalEntries.id],
  }),
  // Time ranges and totals over a period (GET /v1/deposit-totals, `created[gte]`).
  index(`${table}_created_idx`).on(t.orgId, t.environment, t.createdAt),
  // Reconciliation marks everything on a destination and asset up to a ledger.
  index(`${table}_reconciliation_idx`).on(t.destinationId, t.assetId, t.ledgerSeq),
  check(`${table}_amount_check`, positiveAmount(t.amount)),
  check(
    `${table}_position_check`,
    sql`${t.ledgerSeq} >= 1 AND ${t.operationIndex} >= 0 AND ${t.eventIndex} >= 0 AND ${t.decoderVersion} >= 1`,
  ),
  check(`${table}_posted_check`, sql`(${t.postingStatus} = 'posted') = (${t.journalEntryId} IS NOT NULL)`),
];

/** Tokens that arrived at a destination, and whose they are. */
export const deposits = pgTable(
  "deposits",
  {
    ...movementColumns(),
    /** Also set for a disabled address, so an operator can see whose address it was. */
    depositAddressId: uuid("deposit_address_id"),
    customerId: uuid("customer_id"),
    /** Null when the issuer minted the tokens straight to the destination. */
    fromAddress: text("from_address"),
    toAddress: text("to_address").notNull(),
    routingKind: routingKind("routing_kind").notNull(),
    /** Exactly what the payment carried. Text, because an on-chain u64 can exceed our own range. */
    routingValue: text("routing_value"),
    attributionStatus: attributionStatus("attribution_status").notNull(),
    unmatchedReason: unmatchedReason("unmatched_reason"),
  },
  (t) => [
    ...movementConstraints("deposits", t),
    foreignKey({
      name: "deposits_customer_fk",
      columns: [t.orgId, t.environment, t.customerId],
      foreignColumns: [customers.orgId, customers.environment, customers.id],
    }),
    // The address must be one of this destination's own.
    foreignKey({
      name: "deposits_address_fk",
      columns: [t.depositAddressId, t.destinationId],
      foreignColumns: [depositAddresses.id, depositAddresses.destinationId],
    }),
    // When both are set, the customer must be the owner of the address that was paid.
    foreignKey({
      name: "deposits_address_owner_fk",
      columns: [t.depositAddressId, t.customerId],
      foreignColumns: [depositAddresses.id, depositAddresses.customerId],
    }),
    index("deposits_customer_idx").on(t.orgId, t.environment, t.customerId, t.id),
    index("deposits_address_idx").on(t.depositAddressId),
    index("deposits_unmatched_idx").on(t.orgId, t.environment, t.id).where(sql`${t.attributionStatus} = 'unmatched'`),
    index("deposits_failed_idx").on(t.orgId, t.environment, t.id).where(sql`${t.postingStatus} = 'failed'`),
    check("deposits_routing_check", sql`(${t.routingKind} = 'none') = (${t.routingValue} IS NULL)`),
    // A credited deposit names its customer and address; an unmatched one has a reason and nobody.
    // After manual attribution the original reason stays as history.
    check(
      "deposits_attribution_check",
      sql`CASE ${t.attributionStatus}
        WHEN 'attributed' THEN ${t.customerId} IS NOT NULL AND ${t.depositAddressId} IS NOT NULL
          AND ${t.routingKind} = 'u64' AND ${t.unmatchedReason} IS NULL
        WHEN 'unmatched' THEN ${t.customerId} IS NULL AND ${t.unmatchedReason} IS NOT NULL
        WHEN 'manually_attributed' THEN ${t.customerId} IS NOT NULL AND ${t.unmatchedReason} IS NOT NULL
        ELSE false
      END`,
    ),
    check(
      "deposits_unmatched_reason_check",
      sql`${t.unmatchedReason} IS NULL OR CASE ${t.unmatchedReason}
        WHEN 'no_routing_id' THEN ${t.routingKind} = 'none' AND ${t.depositAddressId} IS NULL
        WHEN 'unknown_routing_id' THEN ${t.routingKind} = 'u64' AND ${t.depositAddressId} IS NULL
        WHEN 'address_disabled' THEN ${t.routingKind} = 'u64' AND ${t.depositAddressId} IS NOT NULL
        WHEN 'unsupported_memo_type' THEN ${t.routingKind} IN ('text', 'bytes') AND ${t.depositAddressId} IS NULL
        ELSE false
      END`,
    ),
  ],
);

/** Tokens that left a destination. Centrava only records them; the business moved them. */
export const outflows = pgTable(
  "outflows",
  {
    ...movementColumns(),
    /** Only a transfer names a receiver. */
    kind: outflowKind("kind").notNull(),
    fromAddress: text("from_address").notNull(),
    /** Null when the tokens were burned or clawed back by the issuer. */
    toAddress: text("to_address"),
    classificationStatus: outflowClassification("classification_status").notNull().default("unclassified"),
    classifiedBy: uuid("classified_by"),
    classifiedAt: timestamptz("classified_at"),
  },
  (t) => [
    ...movementConstraints("outflows", t),
    check("outflows_kind_check", sql`(${t.kind} = 'transfer') = (${t.toAddress} IS NOT NULL)`),
    check("outflows_classified_check", sql`(${t.classificationStatus} = 'unclassified') = (${t.classifiedAt} IS NULL)`),
  ],
);
