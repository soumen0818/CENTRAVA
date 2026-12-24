// Stream manager (P4-T01): stream rows, advisory-lock leases and the supervisor, against a real
// PostgreSQL with the real roles (centrava_system for the indexer).
import { newUuid } from "@centrava/core";
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { StreamLease, streamLockKey } from "../../src/indexer/stream-lease.js";
import { StreamSupervisor, type SupervisorEvent } from "../../src/indexer/stream-supervisor.js";
import { currentNetworkEpoch, ensureLiveStream, loadLiveStreams, type StreamRow } from "../../src/indexer/streams.js";
import { runMigrations } from "../../src/migrate.js";
import { indexerStreams } from "../../src/schema/indexer.js";
import { createSystemDatabase, type SystemDatabase } from "../../src/tenant.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";

let database: TestDatabase;
let system: SystemDatabase;
let admin: pg.Client;
const supervisors: StreamSupervisor[] = [];
const leases: StreamLease[] = [];

const FAST = { renewIntervalMs: 100, checkTimeoutMs: 2_000 };

async function waitFor(condition: () => boolean | Promise<boolean>, what: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((done) => setTimeout(done, 25));
  }
  throw new Error(`timed out waiting for: ${what}`);
}

/** Ends every lease connection of one application name, as a crash or network cut would. */
async function cutConnections(applicationName: string): Promise<number> {
  const { rows } = await admin.query<{ n: string }>(
    "SELECT count(pg_terminate_backend(pid))::text AS n FROM pg_stat_activity WHERE application_name = $1",
    [applicationName],
  );
  return Number(rows[0]?.n ?? 0);
}

async function lease(streamId: string, applicationName: string, onLost?: (reason: string) => void) {
  const acquired = await StreamLease.tryAcquire(streamId, {
    url: database.urls.system,
    applicationName,
    ...FAST,
    ...(onLost === undefined ? {} : { onLost }),
  });
  if (acquired !== null) leases.push(acquired);
  return acquired;
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  system = createSystemDatabase({ url: database.urls.system, applicationName: "test-indexer" });
  admin = new pg.Client({ connectionString: database.urls.superuser });
  await admin.connect();
});

afterAll(async () => {
  await Promise.all(supervisors.map((s) => s.stop()));
  await Promise.all(leases.map((l) => l.release()));
  await admin?.end();
  await system?.close();
  await database?.stop();
});

beforeEach(async () => {
  await Promise.all(supervisors.splice(0).map((s) => s.stop()));
  await Promise.all(leases.splice(0).map((l) => l.release()));
  await admin.query("DELETE FROM indexer_streams");
});

describe("stream rows", () => {
  it("start at epoch 1, and ensureLiveStream is idempotent under concurrency", async () => {
    expect(await system.systemTx((tx) => currentNetworkEpoch(tx, "stellar:testnet"))).toBe(1);
    const key = { network: "stellar:testnet" as const, networkEpoch: 1, destinationGroup: 0 };
    const rows = await Promise.all(Array.from({ length: 6 }, () => system.systemTx((tx) => ensureLiveStream(tx, key))));
    expect(new Set(rows.map((r) => r.id)).size).toBe(1);
    expect(rows[0]).toMatchObject({ status: "running", cursor: null, source: "rpc_events" });
  });

  it("loads only the live streams of one network and epoch, in group order", async () => {
    await system.systemTx(async (tx) => {
      for (const group of [2, 0, 1])
        await ensureLiveStream(tx, { network: "stellar:testnet", networkEpoch: 1, destinationGroup: group });
      await ensureLiveStream(tx, { network: "stellar:testnet", networkEpoch: 2, destinationGroup: 0 });
      await ensureLiveStream(tx, { network: "stellar:local", networkEpoch: 1, destinationGroup: 0 });
      // A backfill stream reads a fixed range: never a live stream.
      await tx.insert(indexerStreams).values({
        id: newUuid(),
        network: "stellar:testnet",
        networkEpoch: 1,
        source: "rpc_events",
        destinationGroup: 0,
        rangeStart: 10,
        rangeEnd: 20,
      });
    });
    const live = await system.systemTx((tx) => loadLiveStreams(tx, "stellar:testnet", 1));
    expect(live.map((s) => s.destinationGroup)).toEqual([0, 1, 2]);
    expect(await system.systemTx((tx) => currentNetworkEpoch(tx, "stellar:testnet"))).toBe(2);
  });
});

describe("stream leases", () => {
  it("use stable, distinct, domain-separated 63-bit keys", () => {
    const a = streamLockKey("018f0000-0000-7000-8000-000000000001");
    expect(streamLockKey("018f0000-0000-7000-8000-000000000001")).toBe(a);
    expect(streamLockKey("018f0000-0000-7000-8000-000000000002")).not.toBe(a);
    expect(a >= 0n && a < 2n ** 63n).toBe(true);
  });

  it("are exclusive: a second instance cannot take a held stream until it is released", async () => {
    const id = crypto.randomUUID();
    const a = await lease(id, "lease-a");
    expect(a?.held).toBe(true);
    expect(await lease(id, "lease-b")).toBeNull();
    expect(await a?.renew()).toBe(true);
    await a?.release();
    expect(a?.held).toBe(false);
    expect(await a?.renew()).toBe(false);
    expect((await lease(id, "lease-b"))?.held).toBe(true);
  });

  it("are lost when the connection dies, and the stream is free again at once", async () => {
    const id = crypto.randomUUID();
    const reasons: string[] = [];
    const a = await lease(id, "lease-dying", (reason) => reasons.push(reason));
    expect(await cutConnections("lease-dying")).toBe(1);
    await waitFor(() => reasons.length === 1, "onLost");
    expect(a?.held).toBe(false);
    expect((await lease(id, "lease-standby"))?.held).toBe(true);
    expect(reasons).toHaveLength(1); // reported once
  });

  it("run as the indexer role, and the lock is visible in pg_locks only while held", async () => {
    const id = crypto.randomUUID();
    const a = await lease(id, "lease-visible");
    const count = async () =>
      Number(
        (
          await admin.query<{ n: string }>(
            "SELECT count(*)::text AS n FROM pg_locks l JOIN pg_stat_activity a USING (pid) WHERE l.locktype = 'advisory' AND a.application_name = 'lease-visible' AND a.usename = 'centrava_system'",
          )
        ).rows[0]?.n,
      );
    expect(await count()).toBe(1);
    await a?.release();
    await waitFor(async () => (await count()) === 0, "lock released");
  });
});

describe("stream supervisor", () => {
  async function createStreams(n: number): Promise<StreamRow[]> {
    return system.systemTx(async (tx) => {
      const rows: StreamRow[] = [];
      for (let group = 0; group < n; group++) {
        rows.push(await ensureLiveStream(tx, { network: "stellar:testnet", networkEpoch: 1, destinationGroup: group }));
      }
      return rows;
    });
  }

  /** Records who runs which stream, and any moment where two instances run the same one. */
  function ownershipLog() {
    const active = new Map<string, Set<string>>();
    const overlaps: string[] = [];
    const runs: { instance: string; streamId: string; aborted: boolean }[] = [];
    const worker = (instance: string) => async (stream: StreamRow, signal: AbortSignal) => {
      const owners = active.get(stream.id) ?? new Set<string>();
      if (owners.size > 0) overlaps.push(`${stream.id}: ${instance} started while ${[...owners].join(",")} ran it`);
      owners.add(instance);
      active.set(stream.id, owners);
      const run = { instance, streamId: stream.id, aborted: false };
      runs.push(run);
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      run.aborted = true;
      owners.delete(instance);
    };
    return { active, overlaps, runs, worker };
  }

  function supervisor(
    instance: string,
    worker: (stream: StreamRow, signal: AbortSignal) => Promise<void>,
    events: SupervisorEvent[] = [],
    isCutOff: () => boolean = () => false,
  ) {
    const s = new StreamSupervisor({
      listStreams: async () => {
        if (isCutOff()) throw new Error("database unreachable");
        return system.systemTx((tx) => loadLiveStreams(tx, "stellar:testnet", 1));
      },
      worker,
      lease: { url: database.urls.system, applicationName: `indexer-${instance}`, ...FAST },
      pollIntervalMs: 100,
      retryAfterFailureMs: 400,
      onEvent: (event) => events.push(event),
    });
    supervisors.push(s);
    return s;
  }

  it("two instances: every stream has exactly one owner, and never two at once", async () => {
    const streams = await createStreams(3);
    const log = ownershipLog();
    const a = supervisor("a", log.worker("a"));
    const b = supervisor("b", log.worker("b"));
    a.start();
    b.start();
    await waitFor(() => a.heldStreamIds.length + b.heldStreamIds.length === 3, "all streams taken");
    await new Promise((done) => setTimeout(done, 500)); // several more ticks on both
    const held = [...a.heldStreamIds, ...b.heldStreamIds].sort();
    expect(held).toEqual(streams.map((s) => s.id).sort());
    expect(log.overlaps).toEqual([]);
    expect(log.runs).toHaveLength(3); // nobody re-took a stream it already had
  });

  it("kill the active instance: the standby takes over its streams", async () => {
    const [stream] = await createStreams(1);
    const log = ownershipLog();
    let cutOff = false;
    const a = supervisor("active", log.worker("active"), [], () => cutOff);
    a.start();
    await waitFor(() => a.heldStreamIds.length === 1, "active took the stream");
    const b = supervisor("standby", log.worker("standby"));
    b.start();
    await new Promise((done) => setTimeout(done, 300));
    expect(b.heldStreamIds).toEqual([]); // the standby waits

    // The active instance loses the database (crash, network cut, failover) and stays cut off. If it
    // could reconnect, it might rightly win the free stream back before the standby's next tick.
    cutOff = true;
    expect(await cutConnections("indexer-active")).toBe(1);
    await waitFor(() => log.runs.some((r) => r.instance === "active" && r.aborted), "active worker aborted");
    await waitFor(() => b.heldStreamIds.includes(stream?.id ?? ""), "standby took over", 5_000);
    expect(a.heldStreamIds).toEqual([]);
  });

  it("stop() releases everything, and the other instance takes over on its next tick", async () => {
    await createStreams(2);
    const log = ownershipLog();
    const a = supervisor("first", log.worker("first"));
    a.start();
    await waitFor(() => a.heldStreamIds.length === 2, "first took both");
    const b = supervisor("second", log.worker("second"));
    b.start();
    await a.stop();
    expect(log.runs.filter((r) => r.instance === "first").every((r) => r.aborted)).toBe(true);
    await waitFor(() => b.heldStreamIds.length === 2, "second took both");
    expect(log.overlaps).toEqual([]);
  });

  it("never runs a halted stream, and gives one up when it becomes halted", async () => {
    const [stream] = await createStreams(1);
    const log = ownershipLog();
    const a = supervisor("halts", log.worker("halts"));
    a.start();
    await waitFor(() => a.heldStreamIds.length === 1, "stream taken");
    await system.systemTx((tx) =>
      tx.update(indexerStreams).set({ status: "halted_gap" }).where(sql`id = ${stream?.id}`),
    );
    await waitFor(() => a.heldStreamIds.length === 0, "halted stream given up");
    await new Promise((done) => setTimeout(done, 400));
    expect(a.heldStreamIds).toEqual([]);
    expect(log.runs).toHaveLength(1);
  });

  it("a failing worker releases the stream and is retried after the cool-down", async () => {
    await createStreams(1);
    const events: SupervisorEvent[] = [];
    let attempts = 0;
    const a = supervisor(
      "flaky",
      async () => {
        attempts++;
        throw new Error("RPC down");
      },
      events,
    );
    a.start();
    await waitFor(() => attempts === 1 && a.heldStreamIds.length === 0, "first failure released");
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(["acquired", "worker_failed", "released"]));
    await new Promise((done) => setTimeout(done, 200));
    expect(attempts).toBe(1); // still cooling down
    await waitFor(() => attempts >= 2, "retried after the cool-down", 5_000);
  });

  it("keeps going when listing streams fails, and reports it", async () => {
    const events: SupervisorEvent[] = [];
    let calls = 0;
    const s = new StreamSupervisor({
      listStreams: async () => {
        calls++;
        throw new Error("database restarting");
      },
      worker: async () => undefined,
      lease: { url: database.urls.system, applicationName: "indexer-listing", ...FAST },
      pollIntervalMs: 50,
      onEvent: (event) => events.push(event),
    });
    supervisors.push(s);
    s.start();
    await waitFor(() => calls >= 3, "several ticks");
    expect(events.every((e) => e.type === "tick_failed")).toBe(true);
  });
});
