// Stage 1 ingest, TX1 (P4-T02): raw events and the cursor commit together, duplicates are harmless,
// a crash before or after COMMIT loses and duplicates nothing, a stale instance cannot move the
// cursor, and the processor is notified only for committed pages.
import { newUuid } from "@centrava/core";
import { eq, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CHAIN_EVENTS_CHANNEL, type PageEvent, readStreamPosition, storePage } from "../../src/indexer/ingest.js";
import { readIndexerSnapshot } from "../../src/indexer/monitor.js";
import { ensureLiveStream, type StreamRow } from "../../src/indexer/streams.js";
import { runMigrations } from "../../src/migrate.js";
import { chainEvents, indexerStreams } from "../../src/schema/index.js";
import {
  type AppDatabase,
  createAppDatabase,
  createSystemDatabase,
  type SystemDatabase,
  type TenantPrincipal,
} from "../../src/tenant.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";
import { insertOrganization } from "../support/tenants.js";

let database: TestDatabase;
let system: SystemDatabase;
let app: AppDatabase;
let admin: pg.Client;
let stream: StreamRow;

const TENANT: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
const LEDGER = 6_267_385;

/** A raw event at (ledger, tx, op, index), shaped like the chain source's output. */
function event(ledger: number, tx = 1, index = 0): PageEvent {
  const toid = (BigInt(ledger) << 32n) | (BigInt(tx) << 12n);
  return {
    eventId: `${toid.toString().padStart(19, "0")}-${String(index).padStart(10, "0")}`,
    type: "contract",
    ledger,
    ledgerClosedAt: "2026-12-15T18:49:38Z",
    txHash: "d7352582e5510ed5d121d5523090409ede21b84912b8ff9d54b1cf836cd68bde",
    operationIndex: 0,
    contractId: "CCWBO6JZ77QHNHYNHMP7QP5XYH6MGYXXMSEYAIR4LMGF32PVFVUDB3P2",
    topicsXdr: ["AAAADwAAAAh0cmFuc2Zlcg=="],
    valueXdr: "AAAACgAAAAAAAAAAAAAAADuaygA=",
  };
}

/** The end-of-ledger cursor for `ledger` (V43). */
const endOf = (ledger: number) => `${((BigInt(ledger) << 32n) | 0xffff_ffffn).toString().padStart(19, "0")}-4294967295`;

const page = (ledger: number, events: PageEvent[]) => ({ cursor: endOf(ledger), cursorLedger: ledger, events });

async function storedEventIds(): Promise<string[]> {
  const rows = await system.systemTx((tx) =>
    tx
      .select({ id: chainEvents.eventId })
      .from(chainEvents)
      .where(eq(chainEvents.streamId, stream.id))
      .orderBy(chainEvents.eventId),
  );
  return rows.map((r) => r.id);
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  system = createSystemDatabase({ url: database.urls.system, applicationName: "test-indexer", max: 4 });
  app = createAppDatabase({ url: database.urls.app, applicationName: "test-api", max: 2 });
  admin = new pg.Client({ connectionString: database.urls.superuser });
  await admin.connect();
  await insertOrganization(database, TENANT.orgId, "org-ingest");
});

afterAll(async () => {
  await admin?.end();
  await app?.close();
  await system?.close();
  await database?.stop();
});

beforeEach(async () => {
  await admin.query("DELETE FROM chain_events");
  await admin.query("DELETE FROM indexer_streams");
  stream = await system.systemTx((tx) =>
    ensureLiveStream(tx, { network: "stellar:testnet", networkEpoch: 1, destinationGroup: 0 }),
  );
});

describe("storePage (TX1)", () => {
  it("stores the events with their stream, network and position, and moves the cursor", async () => {
    const events = [event(LEDGER, 1), event(LEDGER, 2, 3)];
    expect(await storePage(system, stream, null, page(LEDGER, events))).toEqual({
      status: "stored",
      inserted: 2,
      duplicates: 0,
    });
    const [row] = await system.systemTx((tx) =>
      tx
        .select()
        .from(chainEvents)
        .where(eq(chainEvents.eventId, events[1]?.eventId ?? "")),
    );
    expect(row).toMatchObject({
      streamId: stream.id,
      network: "stellar:testnet",
      networkEpoch: 1,
      ledger: LEDGER,
      eventIndex: 3,
      eventType: "contract",
      processingStatus: "pending",
      attempts: 0,
    });
    expect(row?.ledgerClosedAt.toISOString()).toBe("2026-12-15T18:49:38.000Z");
    expect(await readStreamPosition(system, stream.id)).toEqual({ cursor: endOf(LEDGER), status: "running" });
  });

  it("an empty page still moves the cursor (a scanned window without events)", async () => {
    expect(await storePage(system, stream, null, page(LEDGER, []))).toEqual({
      status: "stored",
      inserted: 0,
      duplicates: 0,
    });
    expect((await readStreamPosition(system, stream.id))?.cursor).toBe(endOf(LEDGER));
  });

  it("duplicate pages and repeated events produce no duplicate rows", async () => {
    const first = [event(LEDGER, 1), event(LEDGER, 2)];
    await storePage(system, stream, null, page(LEDGER, first));
    // The next page repeats both events (an RPC that resends) and adds one new event.
    const second = [...first, event(LEDGER + 1, 1)];
    expect(await storePage(system, stream, endOf(LEDGER), page(LEDGER + 1, second))).toEqual({
      status: "stored",
      inserted: 1,
      duplicates: 2,
    });
    expect(await storedEventIds()).toEqual([...first, event(LEDGER + 1, 1)].map((e) => e.eventId));
  });

  it("crash before COMMIT: nothing is stored, the cursor is unchanged, and the retry stores it exactly once", async () => {
    const events = [event(LEDGER, 1), event(LEDGER, 2)];
    await expect(
      storePage(system, stream, null, page(LEDGER, events), {
        beforeCommit: async () => {
          throw new Error("process killed");
        },
      }),
    ).rejects.toThrow("process killed");
    expect(await storedEventIds()).toEqual([]);
    expect((await readStreamPosition(system, stream.id))?.cursor).toBeNull();
    // After the restart the page is fetched again from the unchanged cursor.
    expect(await storePage(system, stream, null, page(LEDGER, events))).toMatchObject({
      status: "stored",
      inserted: 2,
    });
    expect(await storedEventIds()).toHaveLength(2);
  });

  it("crash after COMMIT: nothing is lost, and resuming from the stored cursor adds nothing twice", async () => {
    const events = [event(LEDGER, 1), event(LEDGER, 2)];
    await storePage(system, stream, null, page(LEDGER, events)); // committed, then the process died
    const resumed = await readStreamPosition(system, stream.id);
    expect(resumed?.cursor).toBe(endOf(LEDGER));
    // The restarted instance continues from the stored cursor; an RPC that resends old events is harmless.
    const next = [event(LEDGER, 2), event(LEDGER + 1, 1)];
    expect(await storePage(system, stream, resumed?.cursor ?? null, page(LEDGER + 1, next))).toMatchObject({
      inserted: 1,
      duplicates: 1,
    });
    expect(await storedEventIds()).toHaveLength(3);
  });

  it("a stale instance (old expected cursor) cannot move the cursor, and its events roll back", async () => {
    await storePage(system, stream, null, page(LEDGER, [event(LEDGER, 1)]));
    // An instance that still believes the cursor is null tries to store a later page.
    expect(await storePage(system, stream, null, page(LEDGER + 5, [event(LEDGER + 5, 1)]))).toEqual({
      status: "cursor_moved",
      cursor: endOf(LEDGER),
    });
    expect(await storedEventIds()).toEqual([event(LEDGER, 1).eventId]);
    expect((await readStreamPosition(system, stream.id))?.cursor).toBe(endOf(LEDGER));
  });

  it("two instances racing on the same cursor: exactly one stores, no duplicate rows", async () => {
    const events = Array.from({ length: 20 }, (_, i) => event(LEDGER, i + 1));
    const results = await Promise.all([
      storePage(system, stream, null, page(LEDGER, events)),
      storePage(system, stream, null, page(LEDGER, events)),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(["cursor_moved", "stored"]);
    expect(await storedEventIds()).toHaveLength(20);
  });

  it("a halted stream accepts nothing", async () => {
    await admin.query("UPDATE indexer_streams SET status = 'halted_gap' WHERE id = $1", [stream.id]);
    expect(await storePage(system, stream, null, page(LEDGER, [event(LEDGER)]))).toEqual({
      status: "not_running",
      streamStatus: "halted_gap",
    });
    expect(await storedEventIds()).toEqual([]);
  });

  it("refuses to move the cursor backwards, and refuses malformed events without storing anything", async () => {
    await storePage(system, stream, null, page(LEDGER, []));
    await expect(storePage(system, stream, endOf(LEDGER), page(LEDGER - 1, []))).rejects.toThrow(/backwards/);
    await expect(
      storePage(system, stream, endOf(LEDGER), page(LEDGER + 1, [{ ...event(LEDGER + 1), type: "diagnostic" }])),
    ).rejects.toThrow(/event type/);
    await expect(
      storePage(system, stream, endOf(LEDGER), page(LEDGER + 1, [{ ...event(LEDGER + 1), eventId: "bad" }])),
    ).rejects.toThrow(/event ID/);
    expect(await storedEventIds()).toEqual([]);
    expect((await readStreamPosition(system, stream.id))?.cursor).toBe(endOf(LEDGER));
  });

  it("stores a full 1,200-event page in chunks, in one transaction", async () => {
    const events = Array.from({ length: 1_200 }, (_, i) => event(LEDGER + Math.floor(i / 100), (i % 100) + 1));
    expect(await storePage(system, stream, null, page(LEDGER + 12, events))).toMatchObject({ inserted: 1_200 });
    expect(await storedEventIds()).toHaveLength(1_200);
  });

  it("notifies the processor once per committed page, and never for a rolled-back one", async () => {
    const listener = new pg.Client({ connectionString: database.urls.system });
    await listener.connect();
    const payloads: string[] = [];
    listener.on("notification", (message) => payloads.push(message.payload ?? ""));
    await listener.query(`LISTEN ${CHAIN_EVENTS_CHANNEL}`);
    try {
      await storePage(system, stream, null, page(LEDGER, [event(LEDGER)]), {
        beforeCommit: async () => {
          throw new Error("rolled back");
        },
      }).catch(() => undefined);
      await storePage(system, stream, null, page(LEDGER, [event(LEDGER)]));
      await new Promise((done) => setTimeout(done, 300));
      expect(payloads).toEqual([stream.id]);
    } finally {
      await listener.end();
    }
  });

  it("cannot rewrite stored evidence (the indexer role has no UPDATE on those columns)", async () => {
    await storePage(system, stream, null, page(LEDGER, [event(LEDGER)]));
    await expect(
      system.systemTx((tx) => tx.update(chainEvents).set({ valueXdr: "AAAA" }).where(sql`true`)),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
  });
});

it("the stream row is untouched by readers (sanity: one live stream per group)", async () => {
  const rows = await system.systemTx((tx) => tx.select().from(indexerStreams));
  expect(rows).toHaveLength(1);
});

describe("readIndexerSnapshot (metrics and readiness, P4-T08)", () => {
  it("reports the epoch's live streams and counts only that epoch's pending events", async () => {
    await storePage(system, stream, null, page(LEDGER, [event(LEDGER), event(LEDGER, 2)]));
    const other = await system.systemTx((tx) =>
      ensureLiveStream(tx, { network: "stellar:testnet", networkEpoch: 1, destinationGroup: 1 }),
    );
    await admin.query("UPDATE indexer_streams SET status = 'halted_gap' WHERE id = $1", [other.id]);
    // A processed event and an event of another network are not in the queue.
    await admin.query(
      "UPDATE chain_events SET processing_status = 'processed', processed_at = now(), decoder_version = 1 WHERE event_id = $1",
      [event(LEDGER, 2).eventId],
    );
    const local = await system.systemTx((tx) =>
      ensureLiveStream(tx, { network: "stellar:local", networkEpoch: 1, destinationGroup: 0 }),
    );
    await storePage(system, local, null, page(10, [event(10)]));

    const snapshot = await readIndexerSnapshot(system, "stellar:testnet");
    expect(snapshot).toEqual({
      networkEpoch: 1,
      streams: [
        { id: stream.id, destinationGroup: 0, status: "running", cursorLedger: LEDGER, watches: 0 },
        { id: other.id, destinationGroup: 1, status: "halted_gap", cursorLedger: null, watches: 0 },
      ],
      pendingEvents: 1,
    });
  });

  it("follows the network to a new epoch after a reset", async () => {
    await storePage(system, stream, null, page(LEDGER, [event(LEDGER)]));
    const next = await system.systemTx((tx) =>
      ensureLiveStream(tx, { network: "stellar:testnet", networkEpoch: 2, destinationGroup: 0 }),
    );
    const snapshot = await readIndexerSnapshot(system, "stellar:testnet");
    expect(snapshot.networkEpoch).toBe(2);
    expect(snapshot.streams.map((s) => s.id)).toEqual([next.id]);
    expect(snapshot.pendingEvents).toBe(0);
  });
});
