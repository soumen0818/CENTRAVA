// Destination watch set (P4-T04): stable assignment, five per stream, concurrency-safe, catch-up
// applied atomically with the cursor, and the privileges around it.
import { newUuid } from "@centrava/core";
import { eq, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readStreamPosition, storePage } from "../../src/indexer/ingest.js";
import { readIndexerSnapshot } from "../../src/indexer/monitor.js";
import { ensureLiveStream } from "../../src/indexer/streams.js";
import { applyCatchUp, assignDestinations, loadStreamWatches } from "../../src/indexer/watches.js";
import { runMigrations } from "../../src/migrate.js";
import { destinations, indexerStreams, streamWatches } from "../../src/schema/index.js";
import {
  type AppDatabase,
  createAppDatabase,
  createSystemDatabase,
  type SystemDatabase,
  type TenantPrincipal,
} from "../../src/tenant.js";
import { destinationRow, fakeAddress } from "../factories.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";
import { insertOrganization } from "../support/tenants.js";

let database: TestDatabase;
let system: SystemDatabase;
let app: AppDatabase;
let admin: pg.Client;
let epoch = 0;

const TENANT: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
const endOf = (ledger: number) => `${((BigInt(ledger) << 32n) | 0xffff_ffffn).toString().padStart(19, "0")}-4294967295`;

/** Registers `n` destinations on the current test's epoch, one minute apart (so their order is known). */
async function register(n: number, overrides: Partial<typeof destinations.$inferInsert> = {}) {
  const base = Date.UTC(2026, 0, 1) + epoch * 86_400_000;
  const existing = await system.systemTx((tx) =>
    tx.select({ id: destinations.id }).from(destinations).where(eq(destinations.networkEpoch, epoch)),
  );
  const rows = Array.from({ length: n }, (_, i) =>
    destinationRow(TENANT, {
      network: "stellar:testnet",
      networkEpoch: epoch,
      address: fakeAddress("C"),
      createdAt: new Date(base + (existing.length + i) * 60_000),
      ...overrides,
    }),
  );
  await app.tenantTx(TENANT, (tx) => tx.insert(destinations).values(rows));
  return rows;
}

async function watchesByGroup(): Promise<Map<number, string[]>> {
  const rows = await system.systemTx((tx) =>
    tx
      .select({ group: indexerStreams.destinationGroup, destinationId: streamWatches.destinationId })
      .from(streamWatches)
      .innerJoin(indexerStreams, eq(indexerStreams.id, streamWatches.streamId))
      .innerJoin(destinations, eq(destinations.id, streamWatches.destinationId))
      .where(eq(streamWatches.networkEpoch, epoch))
      // Watches made in one transaction share created_at; the destinations' registration order is stable.
      .orderBy(indexerStreams.destinationGroup, destinations.createdAt),
  );
  const groups = new Map<number, string[]>();
  for (const row of rows) groups.set(row.group, [...(groups.get(row.group) ?? []), row.destinationId]);
  return groups;
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  system = createSystemDatabase({ url: database.urls.system, applicationName: "test-indexer", max: 6 });
  app = createAppDatabase({ url: database.urls.app, applicationName: "test-api", max: 2 });
  admin = new pg.Client({ connectionString: database.urls.superuser });
  await admin.connect();
  await insertOrganization(database, TENANT.orgId, "org-watches");
});

afterAll(async () => {
  await admin?.end();
  await app?.close();
  await system?.close();
  await database?.stop();
});

beforeEach(() => {
  epoch++; // a fresh network epoch per test: destinations and watches cannot be deleted between tests
});

describe("assignDestinations", () => {
  it("assigns oldest first, five per stream, creating stream groups as needed", async () => {
    const rows = await register(7);
    const result = await assignDestinations(system, "stellar:testnet", epoch);
    expect(result.assigned).toHaveLength(7);
    expect(result.createdStream).toBe(true);
    const groups = await watchesByGroup();
    expect(groups.get(0)).toEqual(rows.slice(0, 5).map((r) => r.id));
    expect(groups.get(1)).toEqual(rows.slice(5).map((r) => r.id));
    // The monitor sees the same split (readiness treats a stream watching nothing as idle).
    const snapshot = await readIndexerSnapshot(system, "stellar:testnet");
    expect(snapshot.networkEpoch).toBe(epoch);
    expect(snapshot.streams.map((s) => [s.destinationGroup, s.watches])).toEqual([
      [0, 5],
      [1, 2],
    ]);
  });

  it("is stable: assigning again changes nothing, and archiving a destination moves no other", async () => {
    await register(7);
    await assignDestinations(system, "stellar:testnet", epoch);
    const before = await watchesByGroup();
    const [first] = before.get(0) ?? [];
    await app.tenantTx(TENANT, (tx) => tx.update(destinations).set({ status: "archived" }).where(sql`id = ${first}`));
    expect(await assignDestinations(system, "stellar:testnet", epoch)).toEqual({ assigned: [], createdStream: false });
    expect(await watchesByGroup()).toEqual(before); // still watched, nobody moved
  });

  it("fills free slots before opening a new group", async () => {
    await register(7);
    await assignDestinations(system, "stellar:testnet", epoch);
    const later = await register(4);
    const result = await assignDestinations(system, "stellar:testnet", epoch);
    expect(result.assigned.map((a) => a.destinationGroup)).toEqual([1, 1, 1, 2]);
    expect(result.assigned.map((a) => a.destinationId)).toEqual(later.map((r) => r.id));
  });

  it("several instances at once: every destination exactly once, never more than five per stream", async () => {
    await register(17);
    await Promise.all([1, 2, 3, 4].map(() => assignDestinations(system, "stellar:testnet", epoch)));
    const groups = await watchesByGroup();
    const all = [...groups.values()].flat();
    expect(all).toHaveLength(17);
    expect(new Set(all).size).toBe(17);
    expect([...groups.values()].every((ids) => ids.length <= 5)).toBe(true);
  });

  it("gives no new destination to a halted stream", async () => {
    const stream = await system.systemTx((tx) =>
      ensureLiveStream(tx, { network: "stellar:testnet", networkEpoch: epoch, destinationGroup: 0 }),
    );
    await admin.query("UPDATE indexer_streams SET status = 'halted_gap' WHERE id = $1", [stream.id]);
    await register(1);
    const result = await assignDestinations(system, "stellar:testnet", epoch);
    expect(result.assigned[0]?.destinationGroup).toBe(1);
  });

  it("copies the address and first ledger, and starts every watch as catching_up", async () => {
    const [dest] = await register(1, { watchFromLedger: 4_242 });
    const { assigned } = await assignDestinations(system, "stellar:testnet", epoch);
    const watches = await loadStreamWatches(system, assigned[0]?.streamId ?? "");
    expect(watches).toEqual([
      {
        id: expect.any(String),
        destinationId: dest?.id,
        address: dest?.address,
        watchFromLedger: 4_242,
        status: "catching_up",
      },
    ]);
  });
});

describe("applyCatchUp", () => {
  async function streamWithWatch() {
    await register(1, { watchFromLedger: 500 });
    const { assigned } = await assignDestinations(system, "stellar:testnet", epoch);
    const streamId = assigned[0]?.streamId ?? "";
    const stream = { id: streamId, network: "stellar:testnet" as const, networkEpoch: epoch };
    await storePage(system, stream, null, { cursor: endOf(900), cursorLedger: 900, events: [] });
    const [watch] = await loadStreamWatches(system, streamId);
    return { stream, watch };
  }

  it("rewinds the cursor and marks the watch watching, together", async () => {
    const { stream, watch } = await streamWithWatch();
    expect(
      await applyCatchUp(system, stream, endOf(900), { cursor: endOf(499), cursorLedger: 499 }, [watch?.id ?? ""]),
    ).toEqual({
      status: "applied",
    });
    expect((await readStreamPosition(system, stream.id))?.cursor).toBe(endOf(499));
    expect((await loadStreamWatches(system, stream.id))[0]?.status).toBe("watching");
  });

  it("changes nothing for a stale cursor or a halted stream", async () => {
    const { stream, watch } = await streamWithWatch();
    const to = { cursor: endOf(499), cursorLedger: 499 };
    expect(await applyCatchUp(system, stream, endOf(100), to, [watch?.id ?? ""])).toEqual({
      status: "cursor_moved",
      cursor: endOf(900),
    });
    await admin.query("UPDATE indexer_streams SET status = 'halted_reset' WHERE id = $1", [stream.id]);
    expect(await applyCatchUp(system, stream, endOf(900), to, [watch?.id ?? ""])).toEqual({ status: "not_running" });
    expect((await readStreamPosition(system, stream.id))?.cursor).toBe(endOf(900));
    expect((await loadStreamWatches(system, stream.id))[0]?.status).toBe("catching_up");
  });

  it("can rewind to the very start (no cursor), and refuses a half-given position", async () => {
    const { stream, watch } = await streamWithWatch();
    expect(
      await applyCatchUp(system, stream, endOf(900), { cursor: null, cursorLedger: null }, [watch?.id ?? ""]),
    ).toMatchObject({
      status: "applied",
    });
    expect((await readStreamPosition(system, stream.id))?.cursor).toBeNull();
    await expect(applyCatchUp(system, stream, null, { cursor: endOf(1), cursorLedger: null }, [])).rejects.toThrow(
      /together/,
    );
  });
});

describe("privileges and checks", () => {
  it("the indexer cannot rewrite a watch's destination, stream or address", async () => {
    await register(1);
    await assignDestinations(system, "stellar:testnet", epoch);
    for (const set of [{ address: fakeAddress("C") }, { streamId: newUuid() }, { watchFromLedger: 1 }]) {
      await expect(system.systemTx((tx) => tx.update(streamWatches).set(set).where(sql`true`))).rejects.toMatchObject({
        cause: { code: "42501" },
      });
    }
  });

  it("the API role cannot read watches at all", async () => {
    await expect(app.tenantTx(TENANT, (tx) => tx.select().from(streamWatches))).rejects.toMatchObject({
      cause: { code: "42501" },
    });
  });

  it("a destination's first ledger must be positive", async () => {
    await expect(register(1, { watchFromLedger: 0 })).rejects.toMatchObject({ cause: { code: "23514" } });
  });
});
