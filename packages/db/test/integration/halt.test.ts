// Halting a stream (P4-T03): status and platform exception in one transaction, deduplicated per
// stream while open, never for a stream that moved on; and the platform organization itself.
import { newUuid, toPublicId, type Uuid } from "@centrava/core";
import { and, eq, like } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { haltStream, latestStoredEvent, PLATFORM_ORGANIZATION_ID } from "../../src/indexer/halt.js";
import { type PageEvent, readStreamPosition, storePage } from "../../src/indexer/ingest.js";
import { resumeStream } from "../../src/indexer/resume.js";
import { ensureLiveStream, type StreamRow } from "../../src/indexer/streams.js";
import { runMigrations } from "../../src/migrate.js";
import {
  destinations,
  exceptionEvents,
  exceptions,
  organizations,
  outboxEvents,
  streamWatches,
} from "../../src/schema/index.js";
import {
  type AppDatabase,
  createAppDatabase,
  createSystemDatabase,
  type SystemDatabase,
  type TenantPrincipal,
} from "../../src/tenant.js";
import { destinationRow } from "../factories.js";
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

describe("notices to affected organizations", () => {
  const A: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
  const B: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
  const UNAFFECTED: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };

  beforeAll(async () => {
    await insertOrganization(database, A.orgId, "org-notice-a");
    await insertOrganization(database, B.orgId, "org-notice-b");
    await insertOrganization(database, UNAFFECTED.orgId, "org-notice-c");
  });

  async function watched(tenant: TenantPrincipal, streamId = stream.id) {
    const row = destinationRow(tenant);
    await app.tenantTx(tenant, (tx) => tx.insert(destinations).values(row));
    await system.systemTx((tx) =>
      tx.insert(streamWatches).values({
        id: newUuid(),
        network: "stellar:testnet",
        networkEpoch: 1,
        streamId,
        destinationId: row.id,
        address: row.address,
        status: "watching",
      }),
    );
    return toPublicId("dst", row.id as Uuid);
  }
  /** What the tenant itself can see about the current stream. */
  const noticesOf = (tenant: TenantPrincipal) =>
    app.tenantTx(tenant, (tx) =>
      tx
        .select()
        .from(exceptions)
        .where(like(exceptions.dedupeKey, `%:${stream.id}:%`))
        .orderBy(exceptions.id),
    );
  const announced = (tenant: TenantPrincipal, id: string) =>
    system.systemTx((tx) =>
      tx
        .select()
        .from(outboxEvents)
        .where(and(eq(outboxEvents.orgId, tenant.orgId), eq(outboxEvents.eventKey, `exception.opened:${id}`))),
    );
  const resume = () =>
    resumeStream(system, {
      network: "stellar:testnet",
      networkEpoch: 1,
      destinationGroup: group,
      requestedBy: newUuid(),
      actorLabel: "ops@example.com",
      reason: "internal: switched RPC provider",
    });

  it("gives each one its own notice with its own destinations only, announced", async () => {
    const [a1, a2, b1] = [await watched(A), await watched(A), await watched(B)];
    await storePage(system, stream, null, { cursor: endOf(99), cursorLedger: 99, events: [] });
    await haltStream(system, stream, endOf(99), GAP);

    for (const [tenant, own] of [
      [A, [a1, a2]],
      [B, [b1]],
    ] as const) {
      const [notice, ...more] = await noticesOf(tenant);
      expect(more).toEqual([]);
      expect(notice).toMatchObject({ type: "indexer_gap", severity: "critical", status: "open", subjectType: null });
      // Exactly these facts: no RPC, stream, cursor or other organization.
      const { destinations: listed, ...rest } = (notice?.details ?? {}) as { destinations: string[] };
      expect([...listed].sort()).toEqual([...own].sort());
      expect(rest).toEqual({ network: "stellar:testnet", lastLedgerRead: 99 });
      const [event] = await announced(tenant, notice?.id ?? "");
      expect(event?.payload).toMatchObject({
        object: { type: "indexer_gap", subject: null, details: notice?.details },
      });
    }
    expect(await noticesOf(UNAFFECTED)).toEqual([]);
  });

  it("is not repeated for the same stop, and is new for a later one", async () => {
    await watched(A);
    await haltStream(system, stream, null, GAP);
    await resume();
    await haltStream(system, stream, null, GAP); // the gap is still there
    expect(await noticesOf(A)).toHaveLength(1);

    await resume();
    await storePage(system, stream, null, { cursor: endOf(300), cursorLedger: 300, events: [] });
    await haltStream(system, stream, endOf(300), GAP);
    const notices = await noticesOf(A);
    expect(notices.map((row) => row.details["lastLedgerRead"])).toEqual([null, 300]);
    for (const { id } of notices) expect(await announced(A, id)).toHaveLength(1);
  });

  it("a resume adds a note for each side, and only operators see the operator's reason", async () => {
    await watched(A);
    await haltStream(system, stream, null, GAP);
    await resume();

    const [notice] = await noticesOf(A);
    expect(notice?.status).toBe("open");
    const trail = await trailOf([notice?.id ?? ""]);
    expect(trail.map((row) => [row.action, row.actorType])).toEqual([
      ["opened", "system"],
      ["commented", "system"],
    ]);
    expect(trail[1]?.note).toMatch(/reading the network again/);
    expect(JSON.stringify(trail)).not.toContain("RPC provider");

    const [platform] = await openExceptions();
    expect((await trailOf([platform?.id ?? ""])).at(-1)).toMatchObject({
      action: "commented",
      actorType: "user",
      note: "Stream resumed: internal: switched RPC provider",
    });
  });

  it("a reset is announced as a reset", async () => {
    await watched(A);
    await haltStream(system, stream, null, { reason: "halted_reset", title: "testnet was reset", details: {} });
    expect((await noticesOf(A)).map((row) => row.type)).toEqual(["indexer_reset"]);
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
