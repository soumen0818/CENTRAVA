// The tenant's customers and the deposit addresses that identify them (data-model.md §4.3).
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  smallint,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, primaryId, tenantColumns, timestamptz } from "./columns.js";
import { destinations } from "./destinations.js";
import { customerStatus, depositAddressStatus, routingStrategy } from "./enums.js";
import { organizations } from "./organizations.js";

export const customers = pgTable(
  "customers",
  {
    id: primaryId(),
    ...tenantColumns(),
    /** The business's own ID for this customer. A reference, not personal data. */
    externalRef: text("external_ref").notNull(),
    displayName: text("display_name"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    status: customerStatus("status").notNull().default("active"),
    createdAt: createdAt(),
    updatedAt: timestamptz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => sql`now()`),
  },
  (t) => [
    foreignKey({ name: "customers_org_fk", columns: [t.orgId], foreignColumns: [organizations.id] }),
    unique("customers_external_ref_unique").on(t.orgId, t.environment, t.externalRef),
    // Tenant list index, and target of tenant-safe foreign keys (org and environment must match).
    unique("customers_tenant_id_unique").on(t.orgId, t.environment, t.id),
    check("customers_external_ref_check", sql`char_length(${t.externalRef}) BETWEEN 1 AND 255`),
    check("customers_metadata_check", sql`jsonb_typeof(${t.metadata}) = 'object'`),
  ],
);

/**
 * One customer's address on one destination. A payment is attributed by `(destination, routing_id)`,
 * so that pair must never change or be given to someone else, even after the address is disabled.
 */
export const depositAddresses = pgTable(
  "deposit_addresses",
  {
    id: primaryId(),
    ...tenantColumns(),
    customerId: uuid("customer_id").notNull(),
    destinationId: uuid("destination_id").notNull(),
    strategy: routingStrategy("strategy").notNull(),
    /** Random 64-bit ID (ADR-0004). Always a `bigint` in code: a JS number would lose digits. */
    routingId: bigint("routing_id", { mode: "bigint" }).notNull(),
    /** What the payer sees: W…, M…, or G… together with the memo. */
    encodedAddress: text("encoded_address").notNull(),
    memoType: text("memo_type"),
    memoValue: text("memo_value"),
    encodingVersion: smallint("encoding_version").notNull(),
    status: depositAddressStatus("status").notNull().default("active"),
    createdAt: createdAt(),
    disabledAt: timestamptz("disabled_at"),
    disabledBy: uuid("disabled_by"),
  },
  (t) => [
    // Both foreign keys include the tenant, so an address can only join a customer and a
    // destination of the same organization and environment.
    foreignKey({
      name: "deposit_addresses_customer_fk",
      columns: [t.orgId, t.environment, t.customerId],
      foreignColumns: [customers.orgId, customers.environment, customers.id],
    }),
    foreignKey({
      name: "deposit_addresses_destination_fk",
      columns: [t.orgId, t.environment, t.destinationId],
      foreignColumns: [destinations.orgId, destinations.environment, destinations.id],
    }),
    unique("deposit_addresses_routing_unique").on(t.destinationId, t.routingId),
    uniqueIndex("deposit_addresses_active_unique")
      .on(t.destinationId, t.customerId, t.strategy)
      .where(sql`${t.status} = 'active'`),
    // Tenant list index, and target of tenant-safe foreign keys (org and environment must match).
    unique("deposit_addresses_tenant_id_unique").on(t.orgId, t.environment, t.id),
    // Targets of deposits_address_fk and deposits_address_owner_fk.
    unique("deposit_addresses_id_destination_unique").on(t.id, t.destinationId),
    unique("deposit_addresses_id_customer_unique").on(t.id, t.customerId),
    index("deposit_addresses_customer_idx").on(t.orgId, t.environment, t.customerId),
    // Look-up by the address a payer used (dashboard search, ?address=).
    index("deposit_addresses_encoded_idx").on(t.orgId, t.environment, t.encodedAddress),
    check("deposit_addresses_routing_id_check", sql`${t.routingId} BETWEEN 1 AND 9223372036854775807`),
    check("deposit_addresses_encoding_version_check", sql`${t.encodingVersion} >= 1`),
    // The address format must match the strategy, and only the memo strategy has a memo.
    check(
      "deposit_addresses_strategy_check",
      sql`CASE ${t.strategy}
        WHEN 'stellar.muxed_contract' THEN ${t.encodedAddress} ~ '^W[A-Z2-7]{68}$'
          AND ${t.memoType} IS NULL AND ${t.memoValue} IS NULL
        WHEN 'stellar.muxed_account' THEN ${t.encodedAddress} ~ '^M[A-Z2-7]{68}$'
          AND ${t.memoType} IS NULL AND ${t.memoValue} IS NULL
        WHEN 'stellar.memo_id' THEN ${t.encodedAddress} ~ '^G[A-Z2-7]{55}$'
          AND ${t.memoType} IS NOT NULL AND ${t.memoType} = 'id'
          AND ${t.memoValue} IS NOT NULL AND ${t.memoValue} = ${t.routingId}::text
        ELSE false
      END`,
    ),
    check("deposit_addresses_disabled_check", sql`(${t.status} = 'disabled') = (${t.disabledAt} IS NOT NULL)`),
  ],
);
