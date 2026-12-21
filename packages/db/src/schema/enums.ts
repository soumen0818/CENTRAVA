import { pgEnum } from "drizzle-orm/pg-core";

/**
 * Tenant environment. Every tenant-owned row carries one, and row-level security keeps the two
 * apart: testnet data is never visible in a mainnet session (data-model.md §1).
 */
export const environment = pgEnum("environment", ["testnet", "mainnet"]);

/**
 * The blockchain network a row belongs to, spelled as in the API ("network": "stellar:testnet").
 * `stellar:local` is the private development and CI network; it belongs to the testnet environment.
 */
export const network = pgEnum("network", ["stellar:local", "stellar:testnet", "stellar:mainnet"]);

export const assetKind = pgEnum("asset_kind", ["sac_native", "sac_classic", "sep41"]);

export const destinationKind = pgEnum("destination_kind", ["vault_contract", "stellar_account"]);

/** `allocation_paused` stops new deposit addresses; the destination is still watched (FR-DST-4). */
export const destinationStatus = pgEnum("destination_status", ["active", "allocation_paused", "archived"]);

export const customerStatus = pgEnum("customer_status", ["active", "archived"]);

/** How a payment names the customer (ADR-0004): W address, M address, or G address + memo ID. */
export const routingStrategy = pgEnum("routing_strategy", [
  "stellar.muxed_contract",
  "stellar.muxed_account",
  "stellar.memo_id",
]);

export const depositAddressStatus = pgEnum("deposit_address_status", ["active", "disabled"]);
