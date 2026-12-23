import type { StreamRow, StreamSupervisorOptions } from "@centrava/db";
import { describe, expect, it } from "vitest";
import { StreamManager, type StreamManagerDeps, type StreamStore } from "./stream-manager.js";

const holdWorker = async () => undefined;

/** A fake stream store that records what the manager asked for. */
function fakeStore(
  options: { unreachable?: boolean; assign?: () => Awaited<ReturnType<StreamStore["assignDestinations"]>> } = {},
) {
  const calls: string[] = [];
  const stream = { id: "stream-0", status: "running", destinationGroup: 0 } as StreamRow;
  const reach = () => {
    if (options.unreachable === true) throw new Error("connect ECONNREFUSED");
  };
  const store: StreamStore = {
    async currentEpoch() {
      reach();
      calls.push("currentEpoch");
      return 3;
    },
    async ensureStream(epoch, group) {
      calls.push(`ensureStream(${epoch},${group})`);
      return stream;
    },
    async liveStreams(epoch) {
      calls.push(`liveStreams(${epoch})`);
      return [stream];
    },
    async assignDestinations(epoch) {
      calls.push(`assign(${epoch})`);
      return options.assign?.() ?? { assigned: [], createdStream: false };
    },
  };
  return { store, calls, stream };
}

function fakeSupervisor() {
  const state = { started: 0, stopped: 0, ticks: 0, options: undefined as StreamSupervisorOptions | undefined };
  const create = (options: StreamSupervisorOptions) => {
    state.options = options;
    return {
      start: () => {
        state.started++;
      },
      tick: async () => {
        state.ticks++;
      },
      stop: async () => {
        state.stopped++;
      },
      heldStreamIds: ["stream-0"],
    };
  };
  return { state, create };
}

function recordingLog() {
  const lines: { level: string; message: string; context?: Record<string, unknown> }[] = [];
  const at = (level: string) => (message: string, context?: Record<string, unknown>) =>
    lines.push({ level, message, ...(context === undefined ? {} : { context }) });
  return { lines, log: { info: at("info"), warn: at("warn"), error: at("error") } };
}

function manager(overrides: Partial<StreamManagerDeps> = {}) {
  const db = fakeStore();
  const supervisor = fakeSupervisor();
  const { lines, log } = recordingLog();
  const instance = new StreamManager({
    network: "stellar:testnet",
    databaseUrl: "postgresql://centrava_system:x@db/centrava",
    streams: db.store,
    createSupervisor: supervisor.create,
    worker: holdWorker,
    log,
    ...overrides,
  });
  return { instance, db, supervisor, lines };
}

describe("StreamManager", () => {
  it("ensures the first stream of the current epoch, then starts a supervisor for its streams", async () => {
    const { instance, supervisor, lines, db } = manager({ pollIntervalMs: 1_000, renewIntervalMs: 500 });
    await instance.start();
    expect(db.calls).toEqual(["currentEpoch", "ensureStream(3,0)", "assign(3)"]);
    expect(supervisor.state.started).toBe(1);
    expect(supervisor.state.options).toMatchObject({
      worker: holdWorker,
      pollIntervalMs: 1_000,
      lease: {
        url: "postgresql://centrava_system:x@db/centrava",
        applicationName: "centrava-indexer-lease",
        renewIntervalMs: 500,
      },
    });
    expect(await supervisor.state.options?.listStreams()).toEqual([db.stream]);
    expect(db.calls).toContain("liveStreams(3)");
    expect(instance.heldStreamIds).toEqual(["stream-0"]);
    expect(lines[0]).toMatchObject({
      level: "info",
      message: "stream manager starting",
      context: { network: "stellar:testnet", epoch: 3 },
    });
  });

  it("refuses to start when the database is unreachable (the process exits and restarts)", async () => {
    const db = fakeStore({ unreachable: true });
    const { instance, supervisor } = manager({ streams: db.store });
    await expect(instance.start()).rejects.toThrow("ECONNREFUSED");
    expect(supervisor.state.started).toBe(0);
  });

  it("stops the supervisor, which releases the leases", async () => {
    const { instance, supervisor } = manager();
    await instance.start();
    await instance.stop();
    expect(supervisor.state.stopped).toBe(1);
    expect(instance.heldStreamIds).toEqual([]);
    await instance.stop(); // safe twice
  });

  it("logs every supervisor event at the right level, without the connection URL", async () => {
    const { instance, supervisor, lines } = manager();
    await instance.start();
    const emit = supervisor.state.options?.onEvent;
    emit?.({ type: "acquired", streamId: "s" });
    emit?.({ type: "lost", streamId: "s", reason: "lease connection closed" });
    emit?.({ type: "worker_failed", streamId: "s", error: new Error("RPC down") });
    emit?.({ type: "tick_failed", error: "boom" });
    emit?.({ type: "released", streamId: "s" });
    expect(lines.slice(1).map((l) => [l.level, l.message])).toEqual([
      ["info", "stream leased"],
      ["warn", "stream lease lost; worker stopped"],
      ["error", "stream worker failed; retrying later"],
      ["error", "could not check streams"],
      ["info", "stream released"],
    ]);
    expect(JSON.stringify(lines)).not.toContain("centrava_system:x");
  });
});

describe("StreamManager destination assignment (P4-T04)", () => {
  it("assigns on start and then every interval, and leases a new stream group at once", async () => {
    let created = false;
    const db = fakeStore({
      assign: () => {
        const first = !created;
        created = true;
        return {
          assigned: first ? [{ destinationId: "d", streamId: "s1", destinationGroup: 1 }] : [],
          createdStream: first,
        };
      },
    });
    const supervisor = fakeSupervisor();
    const { log, lines } = recordingLog();
    const instance = new StreamManager({
      network: "stellar:testnet",
      databaseUrl: "postgresql://x",
      streams: db.store,
      createSupervisor: supervisor.create,
      worker: holdWorker,
      log,
      assignIntervalMs: 20,
    });
    await instance.start();
    expect(supervisor.state.ticks).toBe(1); // the new group's stream is leased right away
    await new Promise((resolve) => setTimeout(resolve, 90));
    expect(db.calls.filter((c) => c === "assign(3)").length).toBeGreaterThanOrEqual(3);
    expect(lines.some((l) => l.message === "destinations assigned to streams")).toBe(true);
    await instance.stop();
    const after = db.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(db.calls.length).toBe(after); // no assignment after stop
  });

  it("keeps going when an assignment fails, and logs it", async () => {
    let calls = 0;
    const db = fakeStore({
      assign: () => {
        calls++;
        throw new Error("deadlock detected");
      },
    });
    const { log, lines } = recordingLog();
    const instance = new StreamManager({
      network: "stellar:testnet",
      databaseUrl: "postgresql://x",
      streams: db.store,
      createSupervisor: fakeSupervisor().create,
      worker: holdWorker,
      log,
      assignIntervalMs: 20,
    });
    await instance.start();
    await new Promise((resolve) => setTimeout(resolve, 70));
    await instance.stop();
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(lines.filter((l) => l.message === "could not assign destinations").length).toBe(calls);
  });
});
