// The development seed (P2-T09): valid, clearly labelled, and safe to run again.
import { newUuid } from "@centrava/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addCatalogueAssets } from "../../src/asset-catalogue.js";
import { runMigrations } from "../../src/migrate.js";
import * as schema from "../../src/schema/index.js";
import { DEMO_ORGANIZATION, SeedError, seedDemo } from "../../src/seed.js";
import { type AppDatabase, createAppDatabase, type TenantPrincipal } from "../../src/tenant.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";
import { asOwner } from "../support/tenants.js";

const { customers, depositAddresses, destinationAssets, destinations } = schema;
const DEMO: TenantPrincipal = { orgId: DEMO_ORGANIZATION.id, environment: "testnet" };
const TESTNET_XLM = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

let database: TestDatabase;
let app: AppDatabase;

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  app = createAppDatabase({ url: database.urls.app, applicationName: "test-api" });
});

afterAll(async () => {
  await app?.close();
  await database?.stop();
});

describe("addCatalogueAssets", () => {
  it("gives an empty installation its network's assets, once, and no sample data", async () => {
    expect(await addCatalogueAssets(database.urls.owner, "stellar:testnet")).toEqual({ inserted: 2, total: 2 });
    expect(await addCatalogueAssets(database.urls.owner, "stellar:testnet")).toEqual({ inserted: 0, total: 2 });
    expect(await addCatalogueAssets(database.urls.owner, "stellar:mainnet")).toEqual({ inserted: 0, total: 0 });
    const { rows } = await asOwner(database, "select code, verified from assets order by code");
    expect(rows).toEqual([
      { code: "USDC", verified: true },
      { code: "XLM", verified: true },
    ]);
    await asOwner(database, "delete from assets");
  });
});

describe("seedDemo", () => {
  it("refuses, and changes nothing, when another organization has the demo slug", async () => {
    const other = newUuid();
    await asOwner(
      database,
      "insert into organizations (id, name, slug) values ($1, 'Real org', $2)",
      [other, DEMO_ORGANIZATION.slug],
      other,
    );
    await expect(seedDemo(database.urls.owner)).rejects.toBeInstanceOf(SeedError);
    const { rows } = await asOwner(database, "select count(*)::int as n from assets");
    expect(rows[0]?.n).toBe(0);
    await asOwner(database, "delete from organizations where id = $1", [other], other);
  });

  it("seeds once, reuses a catalogue asset that already exists, and changes nothing the second time", async () => {
    // Testnet XLM is already in the catalogue under another ID (added by an operator).
    const existingXlm = newUuid();
    await asOwner(
      database,
      `insert into assets (id, network, contract_id, kind, code, decimals, display_symbol, display_name, verified)
       values ($1, 'stellar:testnet', $2, 'sac_native', 'XLM', 7, 'XLM', 'Lumens', true)`,
      [existingXlm, TESTNET_XLM],
    );

    expect((await seedDemo(database.urls.owner)).inserted).toEqual({
      organizations: 1,
      assets: 1,
      destinations: 1,
      destination_assets: 1,
      customers: 3,
      deposit_addresses: 3,
    });
    expect((await seedDemo(database.urls.owner)).inserted).toEqual({
      organizations: 0,
      assets: 0,
      destinations: 0,
      destination_assets: 0,
      customers: 0,
      deposit_addresses: 0,
    });
    const allowed = await app.tenantTx(DEMO, (tx) =>
      tx.select({ assetId: destinationAssets.assetId }).from(destinationAssets),
    );
    expect(allowed).toEqual([{ assetId: existingXlm }]);
  });

  it("is visible to the API as the demo organization, labelled as sample data", async () => {
    const seen = await app.tenantTx(DEMO, async (tx) => ({
      destinations: await tx.select({ label: destinations.label, network: destinations.network }).from(destinations),
      customers: await tx.select({ name: customers.displayName, metadata: customers.metadata }).from(customers),
      addresses: await tx.select({ address: depositAddresses.encodedAddress }).from(depositAddresses),
    }));
    expect(seen.destinations).toEqual([
      { label: "Sample vault (sample data, not deployed)", network: "stellar:testnet" },
    ]);
    expect(seen.customers.map((c) => c.name).sort()).toEqual([
      "Alice (sample data)",
      "Bob (sample data)",
      "Carol (sample data)",
    ]);
    expect(seen.customers.every((c) => c.metadata["sampleData"] === true)).toBe(true);
    expect(seen.addresses).toHaveLength(3);
    // Nothing on mainnet.
    const mainnet = await app.tenantTx({ ...DEMO, environment: "mainnet" }, (tx) => tx.select().from(customers));
    expect(mainnet).toEqual([]);
    const { rows } = await asOwner(database, "select count(*)::int as n from assets where network = 'stellar:mainnet'");
    expect(rows[0]?.n).toBe(0);
  });
});
