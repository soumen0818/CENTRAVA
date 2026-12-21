// Rows for integration tests: small builders for a tenant's destination, customer and address.
import { newUuid } from "@centrava/core";
import pg from "pg";
import * as schema from "../../src/schema/index.js";
import type { AppDatabase, TenantPrincipal } from "../../src/tenant.js";
import type { TestDatabase } from "./postgres.js";

const { destinations, destinationAssets, customers, depositAddresses } = schema;

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
let counter = 0;
/** A distinct string with a Stellar address's shape. The database checks shape, not checksums. */
export function fakeAddress(prefix: "C" | "G" | "W" | "M"): string {
  counter += 1;
  let n = counter;
  let suffix = "";
  while (n > 0) {
    suffix = BASE32.charAt(n % 32) + suffix;
    n = Math.floor(n / 32);
  }
  return prefix + suffix.padStart(prefix === "C" || prefix === "G" ? 55 : 68, "A");
}

/** Runs SQL as the owner role, optionally as one organization (the owner is subject to RLS too). */
export async function asOwner(
  database: TestDatabase,
  text: string,
  values: unknown[] = [],
  orgId?: string,
): Promise<pg.QueryResult> {
  const client = new pg.Client({ connectionString: database.urls.owner });
  await client.connect();
  try {
    if (orgId !== undefined) await client.query("select set_config('app.org_id', $1, false)", [orgId]);
    return await client.query(text, values);
  } finally {
    await client.end();
  }
}

export function destinationRow(principal: TenantPrincipal, overrides: Partial<typeof destinations.$inferInsert> = {}) {
  return {
    id: newUuid(),
    ...principal,
    network: principal.environment === "mainnet" ? "stellar:mainnet" : "stellar:testnet",
    kind: "vault_contract",
    address: fakeAddress("C"),
    label: "Vault",
    ...overrides,
  } satisfies typeof destinations.$inferInsert;
}

export function customerRow(principal: TenantPrincipal, overrides: Partial<typeof customers.$inferInsert> = {}) {
  const id = newUuid();
  return { id, ...principal, externalRef: `ref-${id}`, ...overrides } satisfies typeof customers.$inferInsert;
}

let nextRoutingId = 1000n;
export function addressRow(
  principal: TenantPrincipal,
  customerId: string,
  destinationId: string,
  overrides: Partial<typeof depositAddresses.$inferInsert> = {},
) {
  nextRoutingId += 1n;
  return {
    id: newUuid(),
    ...principal,
    customerId,
    destinationId,
    strategy: "stellar.muxed_contract",
    routingId: nextRoutingId,
    encodedAddress: fakeAddress("W"),
    encodingVersion: 1,
    ...overrides,
  } satisfies typeof depositAddresses.$inferInsert;
}

/** One destination, allow-listed asset, customer and deposit address for a tenant. */
export async function createTenantData(app: AppDatabase, principal: TenantPrincipal, assetId: string) {
  const destination = destinationRow(principal);
  const customer = customerRow(principal, { externalRef: "user-1" });
  const address = addressRow(principal, customer.id, destination.id);
  await app.tenantTx(principal, async (tx) => {
    await tx.insert(destinations).values(destination);
    await tx
      .insert(destinationAssets)
      .values({ ...principal, destinationId: destination.id, assetId, network: destination.network });
    await tx.insert(customers).values(customer);
    await tx.insert(depositAddresses).values(address);
  });
  return { destination, customer, address };
}

export type TenantData = Awaited<ReturnType<typeof createTenantData>>;

/** Adds an organization, as itself (the owner role is subject to RLS too). */
export async function insertOrganization(database: TestDatabase, id: string, slug: string): Promise<void> {
  await asOwner(database, "insert into organizations (id, name, slug) values ($1, $2, $2)", [id, slug], id);
}

/** Adds a catalogue asset with 7 decimals; services cannot do this themselves. */
export async function insertAsset(
  database: TestDatabase,
  asset: Pick<typeof schema.assets.$inferInsert, "id" | "network" | "kind" | "code" | "issuer" | "verified">,
): Promise<void> {
  await asOwner(
    database,
    `insert into assets
      (id, network, contract_id, kind, code, issuer, decimals, display_symbol, display_name, verified)
      values ($1, $2, $3, $4, $5, $6, 7, $5, $5, $7)`,
    [asset.id, asset.network, fakeAddress("C"), asset.kind, asset.code, asset.issuer ?? null, asset.verified ?? false],
  );
}
