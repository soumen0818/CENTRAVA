// Destination registration (P5-T08): the API's queries as centrava_app, the allow-list, the event
// topic computed in SQL, and the catch-up replay function (migration 0019, verification log O15).
import { randomBytes } from "node:crypto";
import { newUuid } from "@centrava/core";
import { eq, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  allowDestinationAsset,
  disallowDestinationAsset,
  findDestination,
  insertDestination,
  listAssets,
  listDestinations,
  loadOrganization,
  type NewDestination,
  requestDestinationCatchUpReplay,
  updateDestination,
} from "../../src/destinations.js";
import { currentNetworkEpoch, ensureLiveStream } from "../../src/indexer/streams.js";
import { runMigrations } from "../../src/migrate.js";
import { chainEvents, replayRequests } from "../../src/schema/index.js";
import {
  type AppDatabase,
  createAppDatabase,
  createSystemDatabase,
  type SystemDatabase,
  type TenantPrincipal,
} from "../../src/tenant.js";
import { chainEventRow, fakeAddress } from "../factories.js";
import { DENIED, expectPgError, FOREIGN_KEY } from "../support/errors.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";
import { asOwner, insertAsset, insertOrganization } from "../support/tenants.js";

const A: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
const B: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
const XLM = newUuid();
const UNVERIFIED = newUuid();
const XLM_MAINNET = newUuid();

/** Computed with @stellar/stellar-sdk 17.5.0: `new Address(a).toScVal().toXdr("base64")`. */
const TOPIC_VECTORS = [
  [
    "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    "AAAAEgAAAAHXkotywnA8z+r365/0701QSlWouXn8m0UOoshCtNHOYQ==",
  ],
  [
    "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7",
    "AAAAEgAAAAAAAAAAAZRyYo7njrknFNItA5CWPCTZJ+oAmZlIbokfrC2qnCE=",
  ],
] as const;

/**
 * A contract address whose 32-byte key is random. fakeAddress() varies only the last characters,
 * which are mostly the checksum, so its addresses can share a key and therefore a topic.
 */
function contractAddress(): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bytes = randomBytes(54);
  return `CA${Array.from(bytes, (byte) => alphabet.charAt(byte % 32)).join("")}`;
}

let database: TestDatabase;
let app: AppDatabase;
let system: SystemDatabase;
let streamId: string;

function newDestination(principal: TenantPrincipal, overrides: Partial<NewDestination> = {}): NewDestination {
  return {
    id: newUuid(),
    orgId: principal.orgId,
    environment: principal.environment,
    network: "stellar:testnet",
    networkEpoch: 1,
    kind: "vault_contract",
    address: contractAddress(),
    label: "Vault",
    createdBy: newUuid(),
    watchFromLedger: 1000,
    ...overrides,
  };
}

async function register(principal: TenantPrincipal, overrides: Partial<NewDestination> = {}) {
  const destination = newDestination(principal, overrides);
  const stored = await app.tenantTx(principal, (tx) => insertDestination(tx, destination));
  if (stored === undefined) throw new Error("not stored");
  return stored;
}

/** Stores a raw event naming `address` (as the indexer would, for another destination). */
async function storeEventNaming(address: string, ledger: number) {
  const [{ topic }] = (await asOwner(database, "select stellar_address_topic($1) as topic", [address])).rows as [
    { topic: string },
  ];
  await system.systemTx((tx) =>
    tx.insert(chainEvents).values(
      chainEventRow(streamId, {
        ledger,
        topicsXdr: ["AAAADwAAAAh0cmFuc2Zlcg==", `other-${newUuid()}`, topic],
      }),
    ),
  );
}

const replaysOf = (destinationId: string) =>
  system.systemTx((tx) => tx.select().from(replayRequests).where(eq(replayRequests.destinationId, destinationId)));

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  app = createAppDatabase({ url: database.urls.app, applicationName: "test-api", max: 3 });
  system = createSystemDatabase({ url: database.urls.system, applicationName: "test-indexer" });
  await insertOrganization(database, A.orgId, "org-a");
  await insertOrganization(database, B.orgId, "org-b");
  await insertAsset(database, { id: XLM, network: "stellar:testnet", kind: "sac_native", code: "XLM", verified: true });
  await insertAsset(database, {
    id: XLM_MAINNET,
    network: "stellar:mainnet",
    kind: "sac_native",
    code: "XLM",
    verified: true,
  });
  await insertAsset(database, {
    id: UNVERIFIED,
    network: "stellar:testnet",
    kind: "sac_classic",
    code: "USDC",
    issuer: fakeAddress("G"),
    verified: false,
  });
  streamId = (
    await system.systemTx((tx) =>
      ensureLiveStream(tx, { network: "stellar:testnet", networkEpoch: 1, destinationGroup: 0 }),
    )
  ).id;
});

afterAll(async () => {
  await app?.close();
  await system?.close();
  await database?.stop();
});

describe("organization and catalogue", () => {
  it("shows the principal its own organization only", async () => {
    const organization = await app.tenantTx(A, (tx) => loadOrganization(tx));
    expect(organization).toMatchObject({ id: A.orgId, slug: "org-a", mainnetEnabled: false, require2fa: false });
  });

  it("lists the catalogue of one network epoch", async () => {
    const testnet = await app.tenantTx(A, (tx) => listAssets(tx, "stellar:testnet", 1));
    expect(testnet.map((asset) => asset.id).sort()).toEqual([XLM, UNVERIFIED].sort());
    expect(await app.tenantTx(A, (tx) => listAssets(tx, "stellar:testnet", 2))).toEqual([]);
  });

  it("lets centrava_app read the network epoch, and nothing else of indexer_streams", async () => {
    expect(await app.tenantTx(A, (tx) => currentNetworkEpoch(tx, "stellar:testnet"))).toBe(1);
    await expectPgError(
      app.tenantTx(A, (tx) => tx.execute(sql`select cursor from indexer_streams limit 1`)),
      DENIED,
      /permission denied/,
    );
  });
});

describe("stellar_address_topic", () => {
  it.each(TOPIC_VECTORS)("gives the topic @centrava/stellar gives for %s", async (address, topic) => {
    const { rows } = await asOwner(database, "select stellar_address_topic($1) as topic", [address]);
    expect(rows[0]).toEqual({ topic });
  });

  it("refuses anything but a base address", async () => {
    await expect(asOwner(database, "select stellar_address_topic($1)", [fakeAddress("W")])).rejects.toThrow(
      /not a base address/,
    );
  });

  it("is not callable by centrava_app", async () => {
    await expectPgError(
      app.tenantTx(A, (tx) => tx.execute(sql`select stellar_address_topic(${TOPIC_VECTORS[0][0]})`)),
      DENIED,
      /permission denied/,
    );
  });
});

describe("destinations", () => {
  it("stores a destination once per address on a network epoch, across all organizations", async () => {
    const first = await register(A);
    expect(first).toMatchObject({ status: "active", watchFromLedger: 1000, allowedAssets: [] });
    const again = (principal: TenantPrincipal) =>
      app.tenantTx(principal, (tx) => insertDestination(tx, newDestination(principal, { address: first.address })));
    expect(await again(A)).toBeUndefined();
    expect(await again(B)).toBeUndefined();
    // A new network epoch (after a testnet reset) is a new chain: the address is free there.
    expect(
      await app.tenantTx(B, (tx) =>
        insertDestination(tx, newDestination(B, { address: first.address, networkEpoch: 2 })),
      ),
    ).toBeDefined();
  });

  it("lists and finds only the tenant's destinations, newest first, page by page", async () => {
    const tenant: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
    await insertOrganization(database, tenant.orgId, `org-${tenant.orgId}`);
    const made = [await register(tenant), await register(tenant), await register(tenant)];
    const firstPage = await app.tenantTx(tenant, (tx) => listDestinations(tx, { limit: 2 }));
    expect(firstPage.destinations.map((d) => d.id)).toEqual([made[2]?.id, made[1]?.id]);
    expect(firstPage.hasMore).toBe(true);
    const secondPage = await app.tenantTx(tenant, (tx) =>
      listDestinations(tx, { limit: 2, startingAfter: made[1]?.id }),
    );
    expect(secondPage).toMatchObject({ hasMore: false });
    expect(secondPage.destinations.map((d) => d.id)).toEqual([made[0]?.id]);
    expect(await app.tenantTx(B, (tx) => findDestination(tx, made[0]?.id ?? ""))).toBeUndefined();
  });

  it("changes label and status", async () => {
    const destination = await register(A);
    await app.tenantTx(A, (tx) =>
      updateDestination(tx, destination.id, { label: "Renamed", status: "allocation_paused" }),
    );
    expect(await app.tenantTx(A, (tx) => findDestination(tx, destination.id))).toMatchObject({
      label: "Renamed",
      status: "allocation_paused",
    });
  });

  it("allow-lists assets: enable, repeat, disable and enable again, with only enabled ones shown", async () => {
    const destination = await register(A);
    const entry = {
      orgId: A.orgId,
      environment: A.environment,
      destinationId: destination.id,
      assetId: XLM,
      network: "stellar:testnet",
      networkEpoch: 1,
      addedBy: newUuid(),
    } as const;
    expect(await app.tenantTx(A, (tx) => allowDestinationAsset(tx, entry))).toBe(true);
    expect(await app.tenantTx(A, (tx) => allowDestinationAsset(tx, entry))).toBe(false);
    expect((await app.tenantTx(A, (tx) => findDestination(tx, destination.id)))?.allowedAssets).toEqual([
      expect.objectContaining({ id: XLM, displaySymbol: "XLM", decimals: 7 }),
    ]);
    expect(await app.tenantTx(A, (tx) => disallowDestinationAsset(tx, destination.id, XLM))).toBe(true);
    expect(await app.tenantTx(A, (tx) => disallowDestinationAsset(tx, destination.id, XLM))).toBe(false);
    expect((await app.tenantTx(A, (tx) => findDestination(tx, destination.id)))?.allowedAssets).toEqual([]);
    expect(await app.tenantTx(A, (tx) => allowDestinationAsset(tx, entry))).toBe(true);
  });

  it("refuses unverified assets and assets of another network (foreign keys)", async () => {
    const destination = await register(A);
    const entry = {
      orgId: A.orgId,
      environment: A.environment,
      destinationId: destination.id,
      network: "stellar:testnet",
      networkEpoch: 1,
      addedBy: newUuid(),
    } as const;
    await expectPgError(
      app.tenantTx(A, (tx) => allowDestinationAsset(tx, { ...entry, assetId: UNVERIFIED })),
      FOREIGN_KEY,
      /destination_assets_asset_fk/,
    );
    await expectPgError(
      app.tenantTx(A, (tx) => allowDestinationAsset(tx, { ...entry, assetId: XLM_MAINNET })),
      FOREIGN_KEY,
      /destination_assets_asset_fk/,
    );
  });
});

describe("request_destination_catch_up_replay (O15)", () => {
  const request = (principal: TenantPrincipal, destinationId: string) =>
    app.tenantTx(principal, (tx) =>
      requestDestinationCatchUpReplay(tx, { destinationId, replayId: newUuid(), requestedBy: newUuid() }),
    );

  it("records nothing when no stored event names the destination from its first ledger on", async () => {
    const destination = await register(A, { watchFromLedger: 5000 });
    await storeEventNaming(destination.address, 4999); // before it counts
    await storeEventNaming(contractAddress(), 5001); // someone else
    expect(await request(A, destination.id)).toBeUndefined();
    expect(await replaysOf(destination.id)).toEqual([]);
  });

  it("records one replay of [watch_from_ledger, last such ledger] for the destination, once", async () => {
    const destination = await register(A, { watchFromLedger: 6000 });
    await storeEventNaming(destination.address, 6000);
    await storeEventNaming(destination.address, 6003);
    const replay = await request(A, destination.id);
    expect(replay).toMatchObject({ ledgerFrom: 6000, ledgerTo: 6003 });
    const rows = await replaysOf(destination.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: replay?.id,
      network: "stellar:testnet",
      networkEpoch: 1,
      ledgerFrom: 6000,
      ledgerTo: 6003,
      status: "pending",
    });
    expect(rows[0]?.reason).toMatch(/catch-up after registration/);
    expect(await request(A, destination.id)).toBeUndefined();
    expect(await replaysOf(destination.id)).toHaveLength(1);
  });

  it("does nothing for a destination without a first ledger", async () => {
    const destination = await register(A, { watchFromLedger: undefined as unknown as number });
    expect(await request(A, destination.id)).toBeUndefined();
  });

  it("refuses another tenant's destination", async () => {
    const destination = await register(A, { watchFromLedger: 7000 });
    await storeEventNaming(destination.address, 7001);
    await expectPgError(request(B, destination.id), "P0002", /not found in the current tenant/);
    expect(await replaysOf(destination.id)).toEqual([]);
  });

  it("refuses a destination registered more than 15 minutes ago", async () => {
    const destination = await register(A, { watchFromLedger: 8000 });
    await storeEventNaming(destination.address, 8001);
    // As the superuser: no service may change created_at.
    const admin = new pg.Client({ connectionString: database.urls.superuser });
    await admin.connect();
    try {
      await admin.query("update destinations set created_at = now() - interval '16 minutes' where id = $1", [
        destination.id,
      ]);
    } finally {
      await admin.end();
    }
    await expectPgError(request(A, destination.id), DENIED, /only right after registration/);
  });
});
