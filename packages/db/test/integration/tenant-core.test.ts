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
import { addressRow, customerRow, destinationRow, fakeAddress } from "../factories.js";
import { CHECK, DENIED, expectPgError, FOREIGN_KEY, UNIQUE } from "../support/errors.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";
import { asOwner, createTenantData, insertAsset, insertOrganization, type TenantData } from "../support/tenants.js";

const { organizations, assets, destinations, destinationAssets, customers, depositAddresses } = schema;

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

let a: TenantData;
let aMainnet: TenantData;
let b: TenantData;

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  app = createAppDatabase({ url: database.urls.app, applicationName: "test-api", max: 3 });
  system = createSystemDatabase({ url: database.urls.system, applicationName: "test-worker" });

  await insertOrganization(database, ORG_A, "org-a");
  await insertOrganization(database, ORG_B, "org-b");
  const native = { kind: "sac_native", code: "XLM", verified: true } as const;
  await insertAsset(database, { id: XLM, network: "stellar:testnet", ...native });
  await insertAsset(database, { id: XLM_MAINNET, network: "stellar:mainnet", ...native });
  await insertAsset(database, {
    id: UNVERIFIED,
    network: "stellar:testnet",
    kind: "sac_classic",
    code: "USDC",
    issuer: fakeAddress("G"),
    verified: false,
  });

  a = await createTenantData(app, A, XLM);
  aMainnet = await createTenantData(app, A_MAINNET, XLM_MAINNET);
  b = await createTenantData(app, B, XLM);
});

afterAll(async () => {
  await app?.close();
  await system?.close();
  await database?.stop();
});

describe("every table is protected", () => {
  /** Tables without tenant data. Adding one here is a deliberate decision, visible in review. */
  const GLOBAL_TABLES = [
    "assets",
    "chain_events",
    "indexer_streams",
    "replay_requests",
    "stream_watches",
    // Identity tables (migration 0016): they belong to a person, and only centrava_auth reaches them.
    "accounts",
    "sessions",
    "two_factors",
    "users",
    "verifications",
  ];

  it("has row-level security enabled, forced and with a policy, unless listed as global", async () => {
    const { rows } = await asOwner(
      database,
      `
      select c.relname as name, c.relrowsecurity as enabled, c.relforcerowsecurity as forced,
        (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies
      from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
      order by c.relname`,
    );
    expect(rows.length).toBeGreaterThanOrEqual(14);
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

  it("no service role can delete or truncate anything, except short-lived rows and memberships", async () => {
    const { rows } = await asOwner(
      database,
      `
      select r.role, c.relname from pg_class c
      cross join (values ('centrava_app'), ('centrava_system'), ('centrava_auth'), ('centrava_readonly')) r (role)
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
        and has_table_privilege(r.role, c.oid, 'DELETE, TRUNCATE')
      order by r.role, c.relname`,
    );
    expect(rows).toEqual([
      // Migration 0024: removing a member (or leaving) deletes the membership, under row-level
      // security, audited, and never the last owner (trigger). Ledger and evidence never point here.
      { role: "centrava_app", relname: "members" },
      // Migration 0016: signing out, used verification tokens and turning 2FA off delete rows.
      { role: "centrava_auth", relname: "sessions" },
      { role: "centrava_auth", relname: "two_factors" },
      { role: "centrava_auth", relname: "verifications" },
      // Migration 0009: temporary keys, removed after 24 hours.
      { role: "centrava_system", relname: "idempotency_keys" },
      // Migration 0040: expired sessions and links are removed daily. The role cannot read their tokens.
      { role: "centrava_system", relname: "sessions" },
      { role: "centrava_system", relname: "verifications" },
      // Migration 0028: a fan-out queue row is removed once its deliveries exist.
      { role: "centrava_system", relname: "webhook_fanout_queue" },
    ]);
  });

  it("the system and readonly roles can read the tenant core tables but not write them", async () => {
    const { rows } = await asOwner(
      database,
      `
      select r.role, t.name,
        has_table_privilege(r.role, t.name, 'SELECT') as reads,
        has_table_privilege(r.role, t.name, 'INSERT') or has_any_column_privilege(r.role, t.name, 'UPDATE') as writes
      from (values ('centrava_system'), ('centrava_readonly')) r (role)
      cross join (values ('organizations'), ('assets'), ('destinations'), ('destination_assets'),
        ('customers'), ('deposit_addresses')) t (name)`,
    );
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
      asOwner(database, "insert into organizations (id, name, slug) values ($1, 'x', 'org-a')", [id], id),
    ).rejects.toThrow(/organizations_slug_unique/);
    await expect(
      asOwner(
        database,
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
    await expect(asOwner(database, "update assets set verified = false where id = $1", [XLM])).rejects.toThrow(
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
        database,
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
