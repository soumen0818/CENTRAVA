// The tenant core tables (P2-T03): isolation on every table, constraints and column privileges.
import { newUuid } from "@centrava/core";
import { eq, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../../src/migrate.js";
import * as schema from "../../src/schema/index.js";
import {
  type AppDatabase,
  createAppDatabase,
  createSystemDatabase,
  type SystemDatabase,
  type TenantPrincipal,
  type Tx,
} from "../../src/tenant.js";
import { expectPgError } from "../support/errors.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";

const { organizations, assets, destinations, destinationAssets, customers, depositAddresses } = schema;

const UNIQUE = "23505";
const FOREIGN_KEY = "23503";
const CHECK = "23514";
const DENIED = "42501";

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
let counter = 0;
/** A distinct string with a Stellar address's shape. The database checks shape, not checksums. */
function fakeAddress(prefix: "C" | "G" | "W" | "M"): string {
  counter += 1;
  let n = counter;
  let suffix = "";
  while (n > 0) {
    suffix = BASE32.charAt(n % 32) + suffix;
    n = Math.floor(n / 32);
  }
  return prefix + suffix.padStart(prefix === "C" || prefix === "G" ? 55 : 68, "A");
}

const ORG_A = newUuid();
const ORG_B = newUuid();
const A: TenantPrincipal = { orgId: ORG_A, environment: "testnet" };
const A_MAINNET: TenantPrincipal = { orgId: ORG_A, environment: "mainnet" };
const B: TenantPrincipal = { orgId: ORG_B, environment: "testnet" };

const XLM = newUuid();
const XLM_MAINNET = newUuid();
const UNVERIFIED = newUuid();

let database: TestDatabase;
let app: AppDatabase;
let system: SystemDatabase;

/** Runs SQL as the owner role, optionally as one organization (the owner is subject to RLS too). */
async function asOwner(text: string, values: unknown[] = [], orgId?: string): Promise<pg.QueryResult> {
  const client = new pg.Client({ connectionString: database.urls.owner });
  await client.connect();
  try {
    if (orgId !== undefined) await client.query("select set_config('app.org_id', $1, false)", [orgId]);
    return await client.query(text, values);
  } finally {
    await client.end();
  }
}

function destinationRow(principal: TenantPrincipal, overrides: Partial<typeof destinations.$inferInsert> = {}) {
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

function customerRow(principal: TenantPrincipal, overrides: Partial<typeof customers.$inferInsert> = {}) {
  const id = newUuid();
  return { id, ...principal, externalRef: `ref-${id}`, ...overrides } satisfies typeof customers.$inferInsert;
}

let nextRoutingId = 1000n;
function addressRow(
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
async function createTenantData(principal: TenantPrincipal, assetId: string) {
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

type TenantData = Awaited<ReturnType<typeof createTenantData>>;
let a: TenantData;
let aMainnet: TenantData;
let b: TenantData;

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  app = createAppDatabase({ url: database.urls.app, applicationName: "test-api", max: 3 });
  system = createSystemDatabase({ url: database.urls.system, applicationName: "test-worker" });

  for (const [id, slug] of [
    [ORG_A, "org-a"],
    [ORG_B, "org-b"],
  ] as const) {
    await asOwner("insert into organizations (id, name, slug) values ($1, $2, $2)", [id, slug], id);
  }
  const addAsset = `insert into assets
    (id, network, contract_id, kind, code, issuer, decimals, display_symbol, display_name, verified)
    values ($1, $2, $3, $4, $5, $6, 7, $5, $5, $7)`;
  await asOwner(addAsset, [XLM, "stellar:testnet", fakeAddress("C"), "sac_native", "XLM", null, true]);
  await asOwner(addAsset, [XLM_MAINNET, "stellar:mainnet", fakeAddress("C"), "sac_native", "XLM", null, true]);
  await asOwner(addAsset, [
    UNVERIFIED,
    "stellar:testnet",
    fakeAddress("C"),
    "sac_classic",
    "USDC",
    fakeAddress("G"),
    false,
  ]);

  a = await createTenantData(A, XLM);
  aMainnet = await createTenantData(A_MAINNET, XLM_MAINNET);
  b = await createTenantData(B, XLM);
});

afterAll(async () => {
  await app?.close();
  await system?.close();
  await database?.stop();
});

describe("every table is protected", () => {
  /** Tables without tenant data. Adding one here is a deliberate decision, visible in review. */
  const GLOBAL_TABLES = ["assets"];

  it("has row-level security enabled, forced and with a policy, unless listed as global", async () => {
    const { rows } = await asOwner(`
      select c.relname as name, c.relrowsecurity as enabled, c.relforcerowsecurity as forced,
        (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies
      from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
      order by c.relname`);
    expect(rows.length).toBeGreaterThanOrEqual(6);
    for (const table of rows) {
      const isGlobal = GLOBAL_TABLES.includes(table.name);
      expect(table).toEqual({
        name: table.name,
        enabled: !isGlobal,
        forced: !isGlobal,
        policies: isGlobal ? 0 : 1,
      });
    }
  });

  it("no service role can delete or truncate anything", async () => {
    const { rows } = await asOwner(`
      select r.role, c.relname from pg_class c
      cross join (values ('centrava_app'), ('centrava_system'), ('centrava_readonly')) r (role)
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
        and has_table_privilege(r.role, c.oid, 'DELETE, TRUNCATE')`);
    expect(rows).toEqual([]);
  });

  it("the system and readonly roles can read these tables but not write them", async () => {
    const { rows } = await asOwner(`
      select r.role, t.name,
        has_table_privilege(r.role, t.name, 'SELECT') as reads,
        has_table_privilege(r.role, t.name, 'INSERT') or has_any_column_privilege(r.role, t.name, 'UPDATE') as writes
      from (values ('centrava_system'), ('centrava_readonly')) r (role)
      cross join (values ('organizations'), ('assets'), ('destinations'), ('destination_assets'),
        ('customers'), ('deposit_addresses')) t (name)`);
    expect(rows).toHaveLength(12);
    expect(rows.every((row) => row.reads === true && row.writes === false)).toBe(true);
  });
});

describe("tenant isolation", () => {
  const readers = {
    organizations: async (tx: Tx) => (await tx.select({ id: organizations.id }).from(organizations)).map((r) => r.id),
    destinations: async (tx: Tx) => (await tx.select({ id: destinations.id }).from(destinations)).map((r) => r.id),
    destination_assets: async (tx: Tx) =>
      (await tx.select({ id: destinationAssets.destinationId }).from(destinationAssets)).map((r) => r.id),
    customers: async (tx: Tx) => (await tx.select({ id: customers.id }).from(customers)).map((r) => r.id),
    deposit_addresses: async (tx: Tx) =>
      (await tx.select({ id: depositAddresses.id }).from(depositAddresses)).map((r) => r.id),
  };
  const ownIds = (data: TenantData, orgId: string): Record<keyof typeof readers, string[]> => ({
    organizations: [orgId],
    destinations: [data.destination.id],
    destination_assets: [data.destination.id],
    customers: [data.customer.id],
    deposit_addresses: [data.address.id],
  });

  it.each(Object.keys(readers) as (keyof typeof readers)[])("%s: each tenant reads only its own rows", async (name) => {
    expect(await app.tenantTx(A, readers[name])).toEqual(ownIds(a, ORG_A)[name]);
    expect(await app.tenantTx(A_MAINNET, readers[name])).toEqual(ownIds(aMainnet, ORG_A)[name]);
    expect(await app.tenantTx(B, readers[name])).toEqual(ownIds(b, ORG_B)[name]);
  });

  it.each(Object.keys(readers))("%s: a query without tenant context fails", async (name) => {
    const client = new pg.Client({ connectionString: database.urls.app });
    await client.connect();
    try {
      await expect(client.query(`select * from ${name}`)).rejects.toThrow(/tenant context is not set/);
    } finally {
      await client.end();
    }
  });

  it("refuses to insert rows for another organization or environment", async () => {
    const rls = /violates row-level security policy/;
    for (const other of [B, A_MAINNET]) {
      const data = other === B ? b : aMainnet;
      const assetId = other === B ? XLM : XLM_MAINNET;
      const inserts: ((tx: Tx) => Promise<unknown>)[] = [
        (tx) => tx.insert(destinations).values(destinationRow(other)),
        (tx) => tx.insert(customers).values(customerRow(other)),
        (tx) => tx.insert(depositAddresses).values(addressRow(other, data.customer.id, data.destination.id)),
        (tx) =>
          tx
            .insert(destinationAssets)
            .values({ ...other, destinationId: data.destination.id, assetId, network: data.destination.network }),
      ];
      for (const insert of inserts) await expectPgError(app.tenantTx(A, insert), DENIED, rls);
    }
  });

  it("cannot update another tenant's rows (they are invisible)", async () => {
    const counts = await app.tenantTx(A, async (tx) => [
      (await tx.update(destinations).set({ label: "hacked" }).where(eq(destinations.id, b.destination.id))).rowCount,
      (await tx.update(customers).set({ displayName: "hacked" }).where(eq(customers.id, b.customer.id))).rowCount,
      (
        await tx
          .update(depositAddresses)
          .set({ status: "disabled", disabledAt: new Date() })
          .where(eq(depositAddresses.id, b.address.id))
      ).rowCount,
      (
        await tx
          .update(destinationAssets)
          .set({ enabled: false })
          .where(eq(destinationAssets.destinationId, b.destination.id))
      ).rowCount,
    ]);
    expect(counts).toEqual([0, 0, 0, 0]);
  });

  it("refuses references to another tenant's customer or destination", async () => {
    for (const other of [b, aMainnet]) {
      await expectPgError(
        app.tenantTx(A, (tx) => tx.insert(depositAddresses).values(addressRow(A, other.customer.id, a.destination.id))),
        FOREIGN_KEY,
        /deposit_addresses_customer_fk/,
      );
      await expectPgError(
        app.tenantTx(A, (tx) => tx.insert(depositAddresses).values(addressRow(A, a.customer.id, other.destination.id))),
        FOREIGN_KEY,
        /deposit_addresses_destination_fk/,
      );
    }
    await expectPgError(
      app.tenantTx(A, (tx) =>
        tx
          .insert(destinationAssets)
          .values({ ...A, destinationId: b.destination.id, assetId: UNVERIFIED, network: "stellar:testnet" }),
      ),
      FOREIGN_KEY,
      /destination_assets_(destination|asset)/,
    );
  });

  it("the system role sees all tenants (the indexer attributes deposits for everyone)", async () => {
    const ids = await system.systemTx(readers.deposit_addresses);
    expect(ids.sort()).toEqual([a.address.id, aMainnet.address.id, b.address.id].sort());
  });
});

describe("unique constraints", () => {
  it("one address belongs to one organization per network and epoch", async () => {
    const { address } = b.destination;
    await expectPgError(
      app.tenantTx(A, (tx) => tx.insert(destinations).values(destinationRow(A, { address }))),
      UNIQUE,
      /destinations_network_address_unique/,
    );
    // After a testnet reset (new epoch) the same address may be registered again.
    await app.tenantTx(A, async (tx) => {
      await tx.insert(destinations).values(destinationRow(A, { address, networkEpoch: 2 }));
    });
  });

  it("external_ref is unique per organization and environment, not globally", async () => {
    // beforeAll already gave A testnet, A mainnet and B testnet a customer "user-1".
    await expectPgError(
      app.tenantTx(A, (tx) => tx.insert(customers).values(customerRow(A, { externalRef: "user-1" }))),
      UNIQUE,
      /customers_external_ref_unique/,
    );
  });

  it("a routing ID is never reused on a destination, even after its address is disabled", async () => {
    const [first, second] = [customerRow(A), customerRow(A)];
    const address = addressRow(A, first.id, a.destination.id);
    await app.tenantTx(A, async (tx) => {
      await tx.insert(customers).values([first, second]);
      await tx.insert(depositAddresses).values(address);
      await tx
        .update(depositAddresses)
        .set({ status: "disabled", disabledAt: new Date() })
        .where(eq(depositAddresses.id, address.id));
    });
    await expectPgError(
      app.tenantTx(A, (tx) =>
        tx
          .insert(depositAddresses)
          .values(addressRow(A, second.id, a.destination.id, { routingId: address.routingId })),
      ),
      UNIQUE,
      /deposit_addresses_routing_unique/,
    );
    // The first customer can get a new address, because the old one is no longer active…
    const replacement = addressRow(A, first.id, a.destination.id);
    await app.tenantTx(A, (tx) => tx.insert(depositAddresses).values(replacement));
    // …but only one active address per customer, destination and strategy.
    await expectPgError(
      app.tenantTx(A, (tx) => tx.insert(depositAddresses).values(addressRow(A, first.id, a.destination.id))),
      UNIQUE,
      /deposit_addresses_active_unique/,
    );
  });

  it("organization slugs and asset contracts are unique", async () => {
    const id = newUuid();
    await expect(
      asOwner("insert into organizations (id, name, slug) values ($1, 'x', 'org-a')", [id], id),
    ).rejects.toThrow(/organizations_slug_unique/);
    await expect(
      asOwner(
        `insert into assets select $1, network, network_epoch, contract_id, kind, code, issuer, decimals,
          display_symbol, display_name, verified from assets where id = $2`,
        [id, XLM],
      ),
    ).rejects.toThrow(/assets_network_contract_unique/);
  });
});

describe("asset allow-list (fake-token defence)", () => {
  const allow = (assetId: string, extra: Partial<typeof destinationAssets.$inferInsert> = {}) =>
    app.tenantTx(A, (tx) =>
      tx
        .insert(destinationAssets)
        .values({ ...A, destinationId: a.destination.id, assetId, network: "stellar:testnet", ...extra }),
    );

  it("refuses an unverified asset, also when the caller claims it is verified or not", async () => {
    await expectPgError(allow(UNVERIFIED), FOREIGN_KEY, /destination_assets_asset_fk/);
    await expectPgError(allow(UNVERIFIED, { assetVerified: false }), CHECK, /destination_assets_verified_check/);
  });

  it("refuses an asset from another network", async () => {
    await expectPgError(allow(XLM_MAINNET), FOREIGN_KEY, /destination_assets_asset_fk/);
    await expectPgError(
      allow(XLM_MAINNET, { network: "stellar:mainnet" }),
      FOREIGN_KEY,
      /destination_assets_destination_network_fk/,
    );
  });

  it("an asset in use cannot lose its verified flag", async () => {
    await expect(asOwner("update assets set verified = false where id = $1", [XLM])).rejects.toThrow(
      /destination_assets_asset_fk/,
    );
  });

  it("services cannot add or change assets", async () => {
    await expectPgError(
      app.tenantTx(A, (tx) => tx.update(assets).set({ verified: true }).where(eq(assets.id, UNVERIFIED))),
      DENIED,
      /permission denied for table assets/,
    );
    await expectPgError(
      system.systemTx((tx) => tx.update(assets).set({ verified: true }).where(eq(assets.id, UNVERIFIED))),
      DENIED,
      /permission denied for table assets/,
    );
  });

  it("a SEP-41 token can never be marked verified", async () => {
    await expect(
      asOwner(
        `insert into assets (id, network, contract_id, kind, code, decimals, display_symbol, display_name, verified)
         values ($1, 'stellar:testnet', $2, 'sep41', 'FAKE', 7, 'FAKE', 'Fake', true)`,
        [newUuid(), fakeAddress("C")],
      ),
    ).rejects.toThrow(/assets_kind_check/);
  });
});

describe("check constraints", () => {
  it.each<[string, Partial<typeof destinations.$inferInsert>, RegExp]>([
    ["mainnet network in testnet", { network: "stellar:mainnet" }, /destinations_environment_network_check/],
    ["G address for a vault", { address: fakeAddress("G") }, /destinations_address_check/],
    ["muxed W address", { address: fakeAddress("W") }, /destinations_address_check/],
    ["C address for an account", { kind: "stellar_account" }, /destinations_address_check/],
    ["epoch 0", { networkEpoch: 0 }, /destinations_network_epoch_check/],
  ])("destinations reject %s", async (_name, overrides, constraint) => {
    await expectPgError(
      app.tenantTx(A, (tx) => tx.insert(destinations).values(destinationRow(A, overrides))),
      CHECK,
      constraint,
    );
  });

  it.each<[string, Partial<typeof depositAddresses.$inferInsert>, RegExp]>([
    ["routing ID 0 (reserved)", { routingId: 0n }, /routing_id_check/],
    ["a negative routing ID", { routingId: -1n }, /routing_id_check/],
    ["an M address for the W strategy", { encodedAddress: fakeAddress("M") }, /strategy_check/],
    ["a memo on the W strategy", { memoType: "id", memoValue: "1" }, /strategy_check/],
    [
      "a memo strategy without memo",
      { strategy: "stellar.memo_id", encodedAddress: fakeAddress("G") },
      /strategy_check/,
    ],
    [
      "a memo that differs from the routing ID",
      { strategy: "stellar.memo_id", encodedAddress: fakeAddress("G"), memoType: "id", memoValue: "1", routingId: 2n },
      /strategy_check/,
    ],
    ["disabled without a time", { status: "disabled" }, /disabled_check/],
    ["a disabled time while active", { disabledAt: new Date() }, /disabled_check/],
  ])("deposit addresses reject %s", async (_name, overrides, constraint) => {
    await expectPgError(
      app.tenantTx(A, (tx) =>
        tx.insert(depositAddresses).values(addressRow(A, a.customer.id, a.destination.id, overrides)),
      ),
      CHECK,
      constraint,
    );
  });

  it("customers reject an empty external_ref and metadata that is not an object", async () => {
    await expectPgError(
      app.tenantTx(A, (tx) => tx.insert(customers).values(customerRow(A, { externalRef: "" }))),
      CHECK,
      /customers_external_ref_check/,
    );
    await expectPgError(
      app.tenantTx(A, (tx) =>
        tx.insert(customers).values(customerRow(A, { metadata: ["x"] as unknown as Record<string, unknown> })),
      ),
      CHECK,
      /customers_metadata_check/,
    );
  });
});

describe("column privileges", () => {
  it("the API can change the editable columns", async () => {
    const customer = customerRow(A);
    const [updated] = await app.tenantTx(A, async (tx) => {
      await tx.insert(customers).values({ ...customer, updatedAt: new Date("2026-01-01T00:00:00Z") });
      await tx.update(destinations).set({ label: "Renamed", status: "allocation_paused" });
      await tx.update(destinationAssets).set({ enabled: false });
      return tx
        .update(customers)
        .set({ displayName: "Alice", metadata: { tier: "gold" } })
        .where(eq(customers.id, customer.id))
        .returning();
    });
    expect(updated).toMatchObject({ displayName: "Alice", metadata: { tier: "gold" }, status: "active" });
    expect(updated?.updatedAt.getTime()).toBeGreaterThan(new Date("2026-01-01T00:00:00Z").getTime());
  });

  it.each([
    "update deposit_addresses set routing_id = 5",
    "update deposit_addresses set customer_id = gen_random_uuid()",
    "update deposit_addresses set encoded_address = 'x'",
    "update destinations set address = 'x'",
    "update destination_assets set asset_id = gen_random_uuid()",
    "update customers set external_ref = 'x'",
    "update organizations set mainnet_enabled = true",
    "insert into organizations (id, name, slug) values (gen_random_uuid(), 'x', 'x')",
    "delete from deposit_addresses",
    "delete from customers",
  ])("the API cannot run: %s", async (statement) => {
    await expectPgError(
      app.tenantTx(A, (tx) => tx.execute(sql.raw(statement))),
      DENIED,
      /permission denied for table/,
    );
  });
});

describe("64-bit routing IDs", () => {
  it.each([2n ** 53n + 1n, 2n ** 63n - 1n])("%s survives a round trip exactly", async (routingId) => {
    const customer = customerRow(A);
    const [row] = await app.tenantTx(A, async (tx) => {
      await tx.insert(customers).values(customer);
      return tx
        .insert(depositAddresses)
        .values(addressRow(A, customer.id, a.destination.id, { routingId }))
        .returning({ routingId: depositAddresses.routingId });
    });
    expect(row?.routingId).toBe(routingId);
  });
});
