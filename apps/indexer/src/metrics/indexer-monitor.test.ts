import type { IndexerSnapshot } from "@centrava/db";
import { createMetricsRegistry, type Registry } from "@centrava/observability";
import type { ChainHealth } from "@centrava/stellar";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IndexerMetrics } from "./indexer-metrics.js";
import { IndexerMonitor, type IndexerMonitorDeps, READY_MAX_LAG_LEDGERS } from "./indexer-monitor.js";

const STREAM_A = "01a2a1d2-f6da-74f6-8c41-c6dfc3646ce5";
const STREAM_B = "01a2a1d2-f6da-74f6-8c41-c6dfc3646ce6";

const chain = (latestLedger: number, oldestLedger = latestLedger - 17_280): ChainHealth => ({
  latestLedger,
  oldestLedger,
  rpc: "http://localhost:8000",
});

const snapshot = (overrides: Partial<IndexerSnapshot> = {}): IndexerSnapshot => ({
  networkEpoch: 1,
  streams: [{ id: STREAM_A, destinationGroup: 0, status: "running", cursorLedger: 1_000, watches: 1 }],
  pendingEvents: 0,
  ...overrides,
});

/** Reads one sample value of a metric from the registry (undefined when the series is absent). */
async function value(
  registry: Registry,
  name: string,
  labels: Record<string, string> = {},
): Promise<number | undefined> {
  const metric = (await registry.getMetricsAsJSON()).find((m) => m.name === name);
  const sample = (metric?.values ?? []).find((v) =>
    Object.entries(labels).every(([k, l]) => (v.labels as Record<string, unknown>)[k] === l),
  );
  return sample?.value;
}

describe("IndexerMonitor", () => {
  let registry: Registry;
  let metrics: IndexerMetrics;
  let now: number;
  let held: string[];
  let processorHeld: boolean;
  let db: () => Promise<IndexerSnapshot>;
  let rpc: () => Promise<ChainHealth>;
  let onProblem: ReturnType<typeof vi.fn<NonNullable<IndexerMonitorDeps["onProblem"]>>>;

  const monitor = () =>
    new IndexerMonitor({
      snapshot: () => db(),
      chainHealth: () => rpc(),
      heldStreamIds: () => held,
      processorHeld: () => processorHeld,
      metrics,
      onProblem,
      intervalMs: 5_000,
      now: () => now,
    });

  beforeEach(() => {
    registry = createMetricsRegistry("indexer-test");
    metrics = new IndexerMetrics(registry, "stellar:local");
    now = 1_000_000;
    held = [];
    processorHeld = false;
    db = async () => snapshot();
    rpc = async () => chain(1_010);
    onProblem = vi.fn();
  });

  it("is not ready before the first sample", () => {
    const readiness = monitor().readiness();
    expect(readiness.ready).toBe(false);
    expect(readiness.checks.sample).toMatch(/^starting/);
  });

  it("a standby with healthy dependencies is ready and says it holds nothing", async () => {
    const m = monitor();
    await m.sample();
    expect(m.readiness()).toEqual({
      ready: true,
      checks: { database: "ok", rpc: "ok", sample: "ok", lag: "ok" },
      role: { streams: [], processor: false },
      lagLedgers: {},
    });
  });

  it("a holder within the lag limit is ready and reports its lag", async () => {
    held = [STREAM_A];
    processorHeld = true;
    rpc = async () => chain(1_000 + READY_MAX_LAG_LEDGERS);
    const m = monitor();
    await m.sample();
    const readiness = m.readiness();
    expect(readiness.ready).toBe(true);
    expect(readiness.role).toEqual({ streams: [0], processor: true });
    expect(readiness.lagLedgers).toEqual({ "0": READY_MAX_LAG_LEDGERS });
  });

  it("a holder too far behind is not ready; a standby with the same data is", async () => {
    rpc = async () => chain(1_000 + READY_MAX_LAG_LEDGERS + 1);
    const m = monitor();
    await m.sample();
    expect(m.readiness().ready).toBe(true); // standby: the lag is not its job
    held = [STREAM_A];
    const readiness = m.readiness();
    expect(readiness.ready).toBe(false);
    expect(readiness.checks.lag).toBe(`behind: stream 0 is 61 ledgers behind (limit ${READY_MAX_LAG_LEDGERS})`);
  });

  it("a held stream that has not stored its first page counts as behind", async () => {
    held = [STREAM_A];
    db = async () =>
      snapshot({ streams: [{ id: STREAM_A, destinationGroup: 0, status: "running", cursorLedger: null, watches: 1 }] });
    rpc = async () => chain(20_000, 2_000);
    const m = monitor();
    await m.sample();
    expect(m.readiness().ready).toBe(false);
    expect(m.readiness().lagLedgers).toEqual({ "0": 18_001 });
  });

  it("a held stream that watches no destination is idle, not behind", async () => {
    held = [STREAM_A];
    db = async () =>
      snapshot({ streams: [{ id: STREAM_A, destinationGroup: 0, status: "running", cursorLedger: null, watches: 0 }] });
    rpc = async () => chain(20_000, 2_000);
    const m = monitor();
    await m.sample();
    expect(m.readiness()).toMatchObject({ ready: true, role: { streams: [0] }, lagLedgers: {} });
  });

  it("an unreachable database or RPC makes it not ready, logs once per change, and never leaks details", async () => {
    const m = monitor();
    db = async () => {
      throw new Error("password authentication failed for user centrava_system");
    };
    await m.sample();
    await m.sample();
    expect(m.readiness().ready).toBe(false);
    expect(m.readiness().checks.database).toBe("unreachable");
    expect(JSON.stringify(m.readiness())).not.toContain("password");
    expect(onProblem).toHaveBeenCalledTimes(1);
    expect(onProblem).toHaveBeenLastCalledWith("database", expect.any(Error));

    db = async () => snapshot();
    rpc = async () => {
      throw new Error("ECONNREFUSED");
    };
    await m.sample();
    expect(m.readiness().checks).toMatchObject({ database: "ok", rpc: "unreachable" });
    expect(onProblem).toHaveBeenCalledWith("database", null);
    expect(onProblem).toHaveBeenLastCalledWith("rpc", expect.any(Error));
  });

  it("a stuck sampler makes the sample stale", async () => {
    const m = monitor();
    await m.sample();
    now += 15_000;
    expect(m.readiness().checks.sample).toBe("ok");
    now += 1;
    expect(m.readiness().ready).toBe(false);
    expect(m.readiness().checks.sample).toMatch(/^stale/);
  });

  it("reads the leases at scrape time, so a takeover shows at once", async () => {
    expect(await value(registry, "centrava_indexer_leases_held")).toBeUndefined();
    metrics.trackLeases(() => ({ streams: held.length, processor: processorHeld }));
    expect(await value(registry, "centrava_indexer_leases_held", { lease: "processor" })).toBe(0);
    held = [STREAM_A, STREAM_B];
    processorHeld = true;
    expect(await value(registry, "centrava_indexer_leases_held", { lease: "stream" })).toBe(2);
    expect(await value(registry, "centrava_indexer_leases_held", { lease: "processor" })).toBe(1);
  });

  it("publishes ledgers, lag, headroom, queue and status", async () => {
    held = [STREAM_A];
    processorHeld = true;
    db = async () =>
      snapshot({
        streams: [
          { id: STREAM_A, destinationGroup: 0, status: "running", cursorLedger: 1_000, watches: 1 },
          { id: STREAM_B, destinationGroup: 1, status: "halted_gap", cursorLedger: 900, watches: 5 },
        ],
        pendingEvents: 42,
      });
    rpc = async () => chain(1_010, 950);
    await monitor().sample();
    const stream0 = { network: "stellar:local", stream: "0" };
    const stream1 = { network: "stellar:local", stream: "1" };
    expect(await value(registry, "centrava_indexer_latest_network_ledger")).toBe(1_010);
    expect(await value(registry, "centrava_indexer_cursor_ledger", stream0)).toBe(1_000);
    expect(await value(registry, "centrava_indexer_lag_ledgers", stream0)).toBe(10);
    expect(await value(registry, "centrava_indexer_lag_ledgers", stream1)).toBe(110);
    expect(await value(registry, "centrava_indexer_retention_headroom_ledgers", stream0)).toBe(51);
    // Its next ledger (901) is already gone: negative headroom, the gap alert fires.
    expect(await value(registry, "centrava_indexer_retention_headroom_ledgers", stream1)).toBe(-49);
    expect(await value(registry, "centrava_processor_pending_events")).toBe(42);
    expect(await value(registry, "centrava_stream_status", { ...stream1, status: "halted_gap" })).toBe(1);
    expect(await value(registry, "centrava_stream_status", { ...stream1, status: "running" })).toBe(0);
    expect(await value(registry, "centrava_stream_status", { ...stream0, status: "running" })).toBe(1);
  });

  it("drops the series of a stream that is gone (new epoch) and skips lag while the RPC is down", async () => {
    const m = monitor();
    await m.sample();
    expect(await value(registry, "centrava_indexer_lag_ledgers", { stream: "0" })).toBe(10);
    db = async () =>
      snapshot({
        networkEpoch: 2,
        streams: [{ id: STREAM_B, destinationGroup: 3, status: "running", cursorLedger: 5, watches: 1 }],
      });
    rpc = async () => {
      throw new Error("down");
    };
    await m.sample();
    expect(await value(registry, "centrava_indexer_cursor_ledger", { stream: "0" })).toBeUndefined();
    expect(await value(registry, "centrava_indexer_cursor_ledger", { stream: "3" })).toBe(5);
    expect(await value(registry, "centrava_indexer_lag_ledgers", { stream: "3" })).toBeUndefined();
  });

  it("says which dependency is down: without the RPC there is no lag to alert on", async () => {
    const up = (dependency: string) => value(registry, "centrava_indexer_dependency_up", { dependency });
    const m = monitor();
    await m.sample();
    expect([await up("database"), await up("rpc")]).toEqual([1, 1]);
    rpc = async () => {
      throw new Error("down");
    };
    await m.sample();
    expect([await up("database"), await up("rpc")]).toEqual([1, 0]);
    db = async () => {
      throw new Error("down");
    };
    rpc = async () => chain(1_010);
    await m.sample();
    expect([await up("database"), await up("rpc")]).toEqual([0, 1]);
  });

  it("counts processor results and deposits from zero", async () => {
    expect(await value(registry, "centrava_processor_events_total", { result: "failed" })).toBe(0);
    expect(await value(registry, "centrava_deposits_total", { attribution: "unmatched" })).toBe(0);
    metrics.recordBatch({
      processed: 5,
      ignored: 2,
      failed: 1,
      booked: { attributedDeposits: 3, unmatchedDeposits: 1, divergences: 1 },
      idle: true,
    });
    metrics.recordRetry();
    expect(await value(registry, "centrava_processor_events_total", { result: "processed" })).toBe(5);
    expect(await value(registry, "centrava_processor_events_total", { result: "ignored" })).toBe(2);
    expect(await value(registry, "centrava_processor_events_total", { result: "failed" })).toBe(1);
    expect(await value(registry, "centrava_processor_events_total", { result: "retry" })).toBe(1);
    expect(await value(registry, "centrava_deposits_total", { attribution: "attributed" })).toBe(3);
    expect(await value(registry, "centrava_deposits_total", { attribution: "unmatched" })).toBe(1);
    expect(await value(registry, "centrava_processor_replay_divergences_total")).toBe(1);
  });
});
