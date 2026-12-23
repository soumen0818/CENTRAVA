// Halting a stream (P4-T03): status and platform exception in one transaction, deduplicated per
// stream while open, never for a stream that moved on; and the platform organization itself.
import { newUuid } from "@centrava/core";
import { eq } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { haltStream, latestStoredEvent, PLATFORM_ORGANIZATION_ID } from "../../src/indexer/halt.js";
import { type PageEvent, readStreamPosition, storePage } from "../../src/indexer/ingest.js";
import { ensureLiveStream, type StreamRow } from "../../src/indexer/streams.js";
import { runMigrations } from "../../src/migrate.js";
import { exceptionEvents, exceptions, organizations } from "../../src/schema/index.js";
import { type AppDatabase, createAppDatabase, createSystemDatabase, type SystemDatabase } from "../../src/tenant.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";
import { insertOrganization } from "../support/tenants.js";

let database: TestDatabase;
let system: SystemDatabase;
let app: AppDatabase;
let admin: pg.Client;
let stream: StreamRow;
let group = 0;

const GAP = {
  reason: "halted_gap" as const,
  title: "stellar:testnet stream 0 needs ledger 100, the RPC keeps 500 and later",
  details: { neededLedger: 100, oldestLedger: 500, latestLedger: 900, rpc: "https://rpc.example" },
};

function event(ledger: number, tx: number): PageEvent {
  const toid = (BigInt(ledger) << 32n) | (BigInt(tx) << 12n);
  return {
    eventId: `${toid.toString().padStart(19, "0")}-0000000000`,
    type: "contract",
    ledger,
    ledgerClosedAt: "2026-12-15T18:49:38Z",
    txHash: `${String(tx).padStart(2, "0")}`.repeat(32),
    operationIndex: 0,
    contractId: "CCWBO6JZ77QHNHYNHMP7QP5XYH6MGYXXMSEYAIR4LMGF32PVFVUDB3P2",
    topicsXdr: ["AAAADwAAAAh0cmFuc2Zlcg=="],
    valueXdr: "AAAACgAAAAAAAAAAAAAAADuaygA=",
  };
}
const endOf = (ledger: number) => `${((BigInt(ledger) << 32n) | 0xffff_ffffn).toString().padStart(19, "0")}-4294967295`;

/** Platform exceptions about the current test's streams (their dedupe keys end with the stream ID). */
async function openExceptions(streamIds: string[] = [stream.id]) {
  const rows = await system.systemTx((tx) =>
    tx.select().from(exceptions).where(eq(exceptions.orgId, PLATFORM_ORGANIZATION_ID)),
  );
  return rows.filter((row) => streamIds.some((id) => row.dedupeKey.endsWith(id)));
}

async function trailOf(exceptionIds: string[]) {
  const rows = await system.systemTx((tx) => tx.select().from(exceptionEvents));
  return rows.filter((row) => exceptionIds.includes(row.exceptionId));
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  system = createSystemDatabase({ url: database.urls.system, applicationName: "test-indexer" });
  app = createAppDatabase({ url: database.urls.app, applicationName: "test-api", max: 2 });
  admin = new pg.Client({ connectionString: database.urls.superuser });
  await admin.connect();
});

afterAll(async () => {
  await admin?.end();
  await app?.close();
  await system?.close();
  await database?.stop();
});

beforeEach(async () => {
  // Exceptions and their trail are append-only (no DELETE, even here), so each test gets its own
  // stream (a new destination group) and only looks at exceptions about that stream.
  group++;
  stream = await system.systemTx((tx) =>
    ensureLiveStream(tx, { network: "stellar:testnet", networkEpoch: 1, destinationGroup: group }),
  );
});

describe("platform organization (migration 0012)", () => {
  it("exists with its fixed ID, and no tenant can see it", async () => {
    const { rows } = await admin.query("SELECT id, slug FROM organizations WHERE id = $1", [PLATFORM_ORGANIZATION_ID]);
    expect(rows).toEqual([{ id: PLATFORM_ORGANIZATION_ID, slug: "centrava-platform" }]);
    const tenant = { orgId: newUuid(), environment: "testnet" as const };
    await insertOrganization(database, tenant.orgId, "org-halt");
    const visible = await app.tenantTx(tenant, (tx) => tx.select({ id: organizations.id }).from(organizations));
    expect(visible).toEqual([{ id: tenant.orgId }]);
  });
});

describe("haltStream", () => {
  it("halts the stream and opens a critical platform exception with its trail, in one go", async () => {
    await storePage(system, stream, null, { cursor: endOf(99), cursorLedger: 99, events: [] });
    const result = await haltStream(system, stream, endOf(99), GAP);
    expect(result).toMatchObject({ halted: true, newException: true });
    expect(await readStreamPosition(system, stream.id)).toEqual({ cursor: endOf(99), status: "halted_gap" });
    const [exception] = await openExceptions();
    expect(exception).toMatchObject({
      orgId: PLATFORM_ORGANIZATION_ID,
      environment: "testnet",
      type: "indexer_gap",
      severity: "critical",
      status: "open",
      title: GAP.title,
      dedupeKey: `indexer_gap:${stream.id}`,
      details: { ...GAP.details, streamId: stream.id, network: "stellar:testnet", networkEpoch: 1, cursor: endOf(99) },
    });
    const trail = await trailOf([exception?.id ?? ""]);
    expect(trail).toEqual([
      expect.objectContaining({ exceptionId: exception?.id, action: "opened", actorType: "system", actorId: null }),
    ]);
  });

  it("does nothing when the stream moved on (another instance, or an operator)", async () => {
    await storePage(system, stream, null, { cursor: endOf(99), cursorLedger: 99, events: [] });
    expect(await haltStream(system, stream, null, GAP)).toEqual({ halted: false }); // stale cursor
    await admin.query("UPDATE indexer_streams SET status = 'paused' WHERE id = $1", [stream.id]);
    expect(await haltStream(system, stream, endOf(99), GAP)).toEqual({ halted: false }); // not running
    expect(await openExceptions()).toEqual([]);
  });

  it("reporting the same stream again while its exception is open updates it instead of opening another", async () => {
    const first = await haltStream(system, stream, null, GAP);
    await admin.query("UPDATE indexer_streams SET status = 'running' WHERE id = $1", [stream.id]); // an operator resumed it
    const again = await haltStream(system, stream, null, { ...GAP, details: { ...GAP.details, oldestLedger: 700 } });
    expect(again).toMatchObject({ halted: true, newException: false });
    expect(again.halted && first.halted && again.exceptionId === first.exceptionId).toBe(true);
    const open = await openExceptions();
    expect(open).toHaveLength(1);
    expect(open[0]?.details).toMatchObject({ oldestLedger: 700 });
    expect(await trailOf(open.map((row) => row.id))).toHaveLength(1);
  });

  it("opens a new exception once the earlier one is resolved", async () => {
    await haltStream(system, stream, null, GAP);
    await admin.query(
      "UPDATE exceptions SET status = 'resolved', resolved_at = now(), resolution_note = 'backfilled from an archive RPC' WHERE dedupe_key = $1",
      [`indexer_gap:${stream.id}`],
    );
    await admin.query("UPDATE indexer_streams SET status = 'running' WHERE id = $1", [stream.id]);
    expect(await haltStream(system, stream, null, GAP)).toMatchObject({ halted: true, newException: true });
    expect(await openExceptions()).toHaveLength(2);
  });

  it("a reset is its own exception type; mainnet exceptions are filed under mainnet", async () => {
    const reset = { reason: "halted_reset" as const, title: "testnet was reset", details: { latestLedger: 12 } };
    expect(await haltStream(system, stream, null, reset)).toMatchObject({ halted: true });
    const mainnet = await system.systemTx((tx) =>
      ensureLiveStream(tx, { network: "stellar:mainnet", networkEpoch: 1, destinationGroup: 0 }),
    );
    expect(await haltStream(system, mainnet, null, GAP)).toMatchObject({ halted: true });
    const rows = await openExceptions([stream.id, mainnet.id]);
    expect(rows.map((r) => [r.type, r.environment]).sort()).toEqual([
      ["indexer_gap", "mainnet"],
      ["indexer_reset", "testnet"],
    ]);
  });
});

describe("latestStoredEvent", () => {
  it("returns the stream's newest event by chain order, or null", async () => {
    expect(await latestStoredEvent(system, stream)).toBeNull();
    await storePage(system, stream, null, {
      cursor: endOf(120),
      cursorLedger: 120,
      events: [event(110, 2), event(120, 1), event(110, 9)],
    });
    expect(await latestStoredEvent(system, stream)).toMatchObject({
      ledger: 120,
      eventId: event(120, 1).eventId,
      txHash: event(120, 1).txHash,
    });
  });
});
