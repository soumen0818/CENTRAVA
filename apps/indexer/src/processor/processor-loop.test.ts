import type { ProcessBatchResult } from "@centrava/db";
import { describe, expect, it } from "vitest";
import { abortableSleep } from "../ingest/ingest-worker.js";
import {
  type ProcessorEvent,
  type ProcessorLease,
  ProcessorLoop,
  type ProcessorLoopOptions,
} from "./processor-loop.js";

const NONE = { attributedDeposits: 0, unmatchedDeposits: 0, divergences: 0 };
const IDLE: ProcessBatchResult = { processed: 0, ignored: 0, failed: 0, booked: NONE, idle: true };
const BUSY: ProcessBatchResult = { processed: 100, ignored: 0, failed: 0, booked: NONE, idle: false };
const RETRY: ProcessBatchResult = {
  processed: 0,
  ignored: 0,
  failed: 0,
  booked: NONE,
  idle: false,
  retry: { eventId: "0000000000000000001-0000000000", attempts: 1, error: "boom" },
};

function fakeLease(): ProcessorLease & { releases: number; held: boolean } {
  return {
    held: true,
    releases: 0,
    async release() {
      this.held = false;
      this.releases++;
    },
  };
}

async function waitFor(condition: () => boolean, what: string, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** A loop whose sleeps are recorded and return at once (unless real timing is asked for). */
function loop(overrides: Partial<ProcessorLoopOptions> & Pick<ProcessorLoopOptions, "process">) {
  const events: ProcessorEvent[] = [];
  const sleeps: number[] = [];
  const instance = new ProcessorLoop({
    acquire: async () => fakeLease(),
    sleep: async (ms, signal) => {
      sleeps.push(ms);
      await abortableSleep(1, signal);
    },
    random: () => 0.999_999,
    onEvent: (event) => events.push(event),
    ...overrides,
  });
  return { instance, events, sleeps };
}

describe("ProcessorLoop", () => {
  it("drains the queue without waiting, then polls an empty queue", async () => {
    const results = [BUSY, BUSY, IDLE, IDLE];
    let calls = 0;
    const { instance, events, sleeps } = loop({
      process: async () => results[Math.min(calls++, results.length - 1)] as ProcessBatchResult,
      pollIntervalMs: 1_000,
    });
    instance.start();
    await waitFor(() => calls >= 4, "four batches");
    await instance.stop();

    // No sleep between full batches; the poll interval only once the queue is empty.
    expect(sleeps.slice(0, 2)).toEqual([1_000, 1_000]);
    expect(events.filter((e) => e.type === "batch")).toHaveLength(2);
    expect(events[0]).toEqual({ type: "acquired" });
    expect(events.at(-1)).toEqual({ type: "released" });
  });

  it("waits as a standby while another instance holds the lease, then takes over", async () => {
    let attempts = 0;
    let calls = 0;
    const { instance, sleeps } = loop({
      acquire: async () => (++attempts < 3 ? null : fakeLease()),
      process: async () => {
        calls++;
        return IDLE;
      },
      leaseRetryMs: 10_000,
    });
    instance.start();
    await waitFor(() => calls >= 1, "processing after takeover");
    expect(attempts).toBe(3);
    expect(sleeps.slice(0, 2)).toEqual([10_000, 10_000]);
    expect(instance.held).toBe(true);
    await instance.stop();
    expect(instance.held).toBe(false);
  });

  it("backs off exponentially on events to retry and on errors, and resets after success", async () => {
    const script: (ProcessBatchResult | Error)[] = [RETRY, RETRY, new Error("db down"), IDLE, RETRY];
    let calls = 0;
    const { instance, events, sleeps } = loop({
      process: async () => {
        const next = script[Math.min(calls++, script.length - 1)];
        if (next instanceof Error) throw next;
        return next as ProcessBatchResult;
      },
      retryBaseMs: 100,
      retryMaxMs: 250,
      pollIntervalMs: 5_000,
    });
    instance.start();
    await waitFor(() => calls >= 6, "six calls");
    await instance.stop();

    // 100, 200, then capped at 250; success resets; the next retry starts at 100 again.
    expect(sleeps.slice(0, 5)).toEqual([99, 199, 249, 5_000, 99]);
    expect(events.filter((e) => e.type === "retry")[0]).toMatchObject({ eventId: RETRY.retry?.eventId, attempts: 1 });
    expect(events.find((e) => e.type === "error")).toMatchObject({ delayMs: 249 });
  });

  it("wakes early on a notification, and remembers one that came while processing", async () => {
    let notify: () => void = () => undefined;
    let calls = 0;
    const started = Date.now();
    const instance = new ProcessorLoop({
      acquire: async () => fakeLease(),
      listen: async (onNotify) => {
        notify = onNotify;
        return { close: async () => undefined };
      },
      process: async () => {
        calls++;
        if (calls === 1) notify(); // arrives while the batch runs: the next wait must not sleep
        return IDLE;
      },
      pollIntervalMs: 60_000,
    });
    instance.start();
    await waitFor(() => calls >= 2, "second batch without waiting a poll interval");
    // Now idle and waiting a minute; a notification wakes it at once.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls).toBe(2);
    notify();
    await waitFor(() => calls >= 3, "woken by a notification");
    await instance.stop();
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("stops processing when the lease is lost, and tries to take it again", async () => {
    let lose: (reason: string) => void = () => undefined;
    const leases: ReturnType<typeof fakeLease>[] = [];
    let calls = 0;
    const { instance, events } = loop({
      acquire: async (onLost) => {
        lose = (reason) => {
          const lease = leases.at(-1);
          if (lease !== undefined) lease.held = false;
          onLost(reason);
        };
        const lease = fakeLease();
        leases.push(lease);
        return lease;
      },
      process: async () => {
        calls++;
        return IDLE;
      },
      pollIntervalMs: 60_000,
      sleep: abortableSleep,
    });
    instance.start();
    await waitFor(() => calls >= 1, "first batch");
    lose("the advisory lock is no longer held");
    await waitFor(() => leases.length >= 2, "lease taken again");
    await instance.stop();

    expect(events.map((e) => e.type)).toEqual(
      expect.arrayContaining(["acquired", "lost", "released", "acquired", "released"]),
    );
    // A lost lease is not released (it is already gone); the final one is.
    expect(leases[0]?.releases).toBe(0);
    expect(leases[1]?.releases).toBe(1);
  });

  it("keeps polling when it cannot listen, and tries to listen again when idle", async () => {
    let listenCalls = 0;
    let calls = 0;
    const { instance, events } = loop({
      listen: async () => {
        listenCalls++;
        throw new Error("no listener today");
      },
      process: async () => {
        calls++;
        return IDLE;
      },
    });
    instance.start();
    await waitFor(() => calls >= 3, "polling continues");
    await instance.stop();
    expect(listenCalls).toBeGreaterThanOrEqual(3);
    expect(events.some((e) => e.type === "listen_failed")).toBe(true);
  });

  it("retries after the lease cannot even be attempted (database down)", async () => {
    let attempts = 0;
    const { instance, events, sleeps } = loop({
      acquire: async () => {
        attempts++;
        if (attempts === 1) throw new Error("connection refused");
        return fakeLease();
      },
      process: async () => IDLE,
      leaseRetryMs: 7_000,
    });
    instance.start();
    await waitFor(() => instance.held, "lease after the error");
    await instance.stop();
    expect(sleeps[0]).toBe(7_000);
    expect(events[0]).toMatchObject({ type: "error", delayMs: 7_000 });
  });

  it("stop() during a long wait returns promptly and releases the lease", async () => {
    const lease = fakeLease();
    let calls = 0;
    const instance = new ProcessorLoop({
      acquire: async () => lease,
      process: async () => {
        calls++;
        return IDLE;
      },
      pollIntervalMs: 60_000,
    });
    instance.start();
    await waitFor(() => calls >= 1, "first batch");
    const started = Date.now();
    await instance.stop();
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(lease.releases).toBe(1);
  });
});
