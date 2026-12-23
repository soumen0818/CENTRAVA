// Assets, destinations and the per-destination asset allow-list (data-model.md §4.2).
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  smallint,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { chainColumns, createdAt, primaryId, tenantColumns, timestamptz } from "./columns.js";
import { assetKind, destinationKind, destinationStatus } from "./enums.js";
import { organizations } from "./organizations.js";

/** Tokens Centrava knows, per network. One catalogue for all tenants; services can only read it. */
export const assets = pgTable(
  "assets",
  {
    id: primaryId(),
    ...chainColumns(),
    contractId: text("contract_id").notNull(),
    kind: assetKind("kind").notNull(),
    code: text("code").notNull(),
    issuer: text("issuer"),
    decimals: smallint("decimals").notNull(),
    displaySymbol: text("display_symbol").notNull(),
    displayName: text("display_name").notNull(),
    /** True only when `contract_id` equals the SAC ID derived from the asset (stellar-integration.md §4.2). */
    verified: boolean("verified").notNull().default(false),
  },
  (t) => [
    unique("assets_network_contract_unique").on(t.network, t.networkEpoch, t.contractId),
    // Target of destination_assets_asset_fk.
    unique("assets_id_network_verified_unique").on(t.id, t.network, t.networkEpoch, t.verified),
    check("assets_network_epoch_check", sql`${t.networkEpoch} >= 1`),
    check("assets_contract_id_check", sql`${t.contractId} ~ '^C[A-Z2-7]{55}$'`),
    check("assets_decimals_check", sql`${t.decimals} BETWEEN 0 AND 38`),
    // What each kind of asset must look like. Only SACs have an ID we can derive and verify.
    check(
      "assets_kind_check",
      sql`CASE ${t.kind}
        WHEN 'sac_native' THEN ${t.code} = 'XLM' AND ${t.issuer} IS NULL AND ${t.decimals} = 7
        WHEN 'sac_classic' THEN ${t.code} ~ '^[A-Za-z0-9]{1,12}$' AND ${t.issuer} IS NOT NULL
          AND ${t.issuer} ~ '^G[A-Z2-7]{55}$' AND ${t.decimals} = 7
        WHEN 'sep41' THEN ${t.issuer} IS NULL AND NOT ${t.verified}
        ELSE false
      END`,
    ),
  ],
);

/** An on-chain address a tenant receives deposits on. */
export const destinations = pgTable(
  "destinations",
  {
    id: primaryId(),
    ...tenantColumns(),
    ...chainColumns(),
    kind: destinationKind("kind").notNull(),
    /** Base address (C… or G…), never a muxed W… or M… address. */
    address: text("address").notNull(),
    label: text("label").notNull(),
    status: destinationStatus("status").notNull().default("active"),
    /** The user or API key that registered it; the audit log has the full record. */
    createdBy: uuid("created_by"),
    /**
     * The first ledger whose payments count: the network's latest ledger when the destination was
     * registered (set by the API, P5-T08). The indexer catches a new destination up from here.
     * Null when unknown: the indexer then starts from the oldest ledger its RPC still keeps.
     */
    watchFromLedger: integer("watch_from_ledger"),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({ name: "destinations_org_fk", columns: [t.orgId], foreignColumns: [organizations.id] }),
    check("destinations_watch_from_ledger_check", sql`${t.watchFromLedger} IS NULL OR ${t.watchFromLedger} >= 1`),
    // Global on purpose: two organizations can never watch the same address (data-model.md §4.2).
    unique("destinations_network_address_unique").on(t.network, t.networkEpoch, t.address),
    // Tenant list index, and target of tenant-safe foreign keys (org and environment must match).
    unique("destinations_tenant_id_unique").on(t.orgId, t.environment, t.id),
    // Target of destination_assets_destination_network_fk.
    unique("destinations_id_network_unique").on(t.id, t.network, t.networkEpoch),
    check("destinations_network_epoch_check", sql`${t.networkEpoch} >= 1`),
    check(
      "destinations_environment_network_check",
      sql`(${t.environment} = 'mainnet') = (${t.network} = 'stellar:mainnet')`,
    ),
    check(
      "destinations_address_check",
      sql`CASE ${t.kind}
        WHEN 'vault_contract' THEN ${t.address} ~ '^C[A-Z2-7]{55}$'
        WHEN 'stellar_account' THEN ${t.address} ~ '^G[A-Z2-7]{55}$'
        ELSE false
      END`,
    ),
  ],
);

/**
 * The asset allow-list: only these tokens can create deposits on a destination (fake-token
 * defence, stellar-integration.md §4.2). The foreign keys make a wrong entry impossible: the
 * destination must be the tenant's own, the asset must be on the same network, and it must be a
 * verified SAC. Removing an asset sets `enabled = false`, so who added it stays on record.
 */
export const destinationAssets = pgTable(
  "destination_assets",
  {
    ...tenantColumns(),
    destinationId: uuid("destination_id").notNull(),
    assetId: uuid("asset_id").notNull(),
    ...chainColumns(),
    /** Always true; exists so the foreign key can require `assets.verified = true`. */
    assetVerified: boolean("asset_verified").notNull().default(true),
    enabled: boolean("enabled").notNull().default(true),
    addedBy: uuid("added_by"),
    addedAt: timestamptz("added_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "destination_assets_pk", columns: [t.destinationId, t.assetId] }),
    foreignKey({
      name: "destination_assets_destination_fk",
      columns: [t.orgId, t.environment, t.destinationId],
      foreignColumns: [destinations.orgId, destinations.environment, destinations.id],
    }),
    foreignKey({
      name: "destination_assets_destination_network_fk",
      columns: [t.destinationId, t.network, t.networkEpoch],
      foreignColumns: [destinations.id, destinations.network, destinations.networkEpoch],
    }),
    foreignKey({
      name: "destination_assets_asset_fk",
      columns: [t.assetId, t.network, t.networkEpoch, t.assetVerified],
      foreignColumns: [assets.id, assets.network, assets.networkEpoch, assets.verified],
    }),
    check("destination_assets_verified_check", sql`${t.assetVerified}`),
    index("destination_assets_tenant_idx").on(t.orgId, t.environment, t.destinationId),
    index("destination_assets_asset_idx").on(t.assetId),
  ],
);
