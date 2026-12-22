// Column builders shared by several tables, so every table spells them the same way.
import type { RawAmount } from "@centrava/core";
import { customType, integer, jsonb, numeric, timestamp, uuid } from "drizzle-orm/pg-core";
import { environment, network } from "./enums.js";

/** Primary key: a UUIDv7 made by the application (`newUuid` in @centrava/core, ADR-0017). */
export const primaryId = () => uuid("id").primaryKey();

/**
 * A UTC timestamp with millisecond precision. JavaScript dates hold milliseconds only, so storing
 * more would make a value change when it is read and written back.
 */
export const timestamptz = (name: string) => timestamp(name, { withTimezone: true, precision: 3, mode: "date" });

export const createdAt = () => timestamptz("created_at").notNull().defaultNow();

/** Row-level security compares these two columns with the tenant context (data-model.md §2). */
export const tenantColumns = () => ({
  orgId: uuid("org_id").notNull(),
  environment: environment("environment").notNull(),
});

/** Testnet is reset periodically; the epoch keeps old and new chain data apart (data-model.md §1). */
export const chainColumns = () => ({
  network: network("network").notNull(),
  networkEpoch: integer("network_epoch").notNull().default(1),
});

/**
 * A token amount in raw units (ADR-0012): exact, and always a `bigint` in code. The table adds a
 * range check, because NUMERIC(39,0) can hold slightly more than the i128 amounts of a token.
 */
export const rawAmountColumn = (name: string) =>
  numeric(name, { precision: 39, scale: 0, mode: "bigint" }).$type<RawAmount>();

/** Raw bytes (BYTEA): key hashes, encrypted secrets, request fingerprints. */
export const bytea = customType<{ data: Uint8Array; driverData: Buffer }>({
  dataType: () => "bytea",
  toDriver: (value) => Buffer.from(value),
  fromDriver: (value) => new Uint8Array(value),
});

/** A JSON object column (a CHECK on the table makes sure it is an object, not an array or value). */
export const jsonObject = (name: string) => jsonb(name).$type<Record<string, unknown>>().notNull().default({});
