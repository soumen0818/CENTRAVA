import { pgEnum } from "drizzle-orm/pg-core";

/**
 * Tenant environment. Every tenant-owned row carries one, and row-level security keeps the two
 * apart: testnet data is never visible in a mainnet session (data-model.md §1).
 */
export const environment = pgEnum("environment", ["testnet", "mainnet"]);
