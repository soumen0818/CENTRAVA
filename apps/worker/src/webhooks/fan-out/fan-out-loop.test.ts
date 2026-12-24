import type { FanOutResult } from "@centrava/db";
import { describe, expect, it, vi } from "vitest";
import { backoffDelay, type FanOutEvent, FanOutLoop, type FanOutLoopOptions } from "./fan-out-loop.js";

const idle: FanOutResult = { events: 0, deliveries: 0, idle: true };
const full = (events: number, deliveries: number): FanOutResult => ({ events, deliveries, idle: false });

/** A loop whose sleeps are recorded and end at once, stopping after `rounds` fan-out calls. */
function harness(results: (FanOutResult | Error)[], overrides: Partial<FanOutLoopOptions> = {}) {
  const events: FanOutEvent[] = [];
  const sleeps: number[] = [];
  let calls = 0;
  let loop: FanOutLoop | undefined;
  const fanOut = vi.fn(async () => {
    const next = results[calls++];
    if (calls >= results.length) void loop?.stop(); // aborts at once: no further calls
    if (next instanceof Error) throw next;
    return next ?? idle;
  });
  loop = new FanOutLoop({
    fanOut,
    onEvent: (event) => events.push(event),
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    random: () => 1,
    ...overrides,
  });
  return { loop, fanOut, events, sleeps };
}

describe("FanOutLoop", () => {
  it("drains full batches back to back, and waits the poll interval once the queue is empty", async () => {
    const { loop, fanOut, events, sleeps } = harness(
      [full(100, 150), full(100, 90), { events: 3, deliveries: 2, idle: true }, idle],
      {
        pollIntervalMs: 500,
      },
    );
    loop.start();
    await vi.waitFor(() => expect(fanOut).toHaveBeenCalledTimes(4));
    await loop.stop();
    expect(events).toEqual([
      { type: "batch", events: 100, deliveries: 150 },
      { type: "batch", events: 100, deliveries: 90 },
      { type: "batch", events: 3, deliveries: 2 },
    ]);
    // No wait between full batches; one after the idle round (the last one stops the loop).
    expect(sleeps).toEqual([500]);
  });

  it("backs off exponentially after failures and resets after a success", async () => {
    const boom = new Error("connection lost");
    const { loop, fanOut, events, sleeps } = harness([boom, boom, boom, idle, boom], {
      retryBaseMs: 100,
      retryMaxMs: 250,
      pollIntervalMs: 1_000,
    });
    loop.start();
    await vi.waitFor(() => expect(fanOut).toHaveBeenCalledTimes(5));
    await loop.stop();
    expect(
      events.filter((event) => event.type === "error").map((event) => "delayMs" in event && event.delayMs),
    ).toEqual([100, 200, 250, 100]);
    expect(sleeps).toEqual([100, 200, 250, 1_000, 100]);
  });

  it("wakes early on a notification, and still polls when listening fails", async () => {
    let notify: () => void = () => undefined;
    const close = vi.fn(async () => undefined);
    const listen = vi.fn(async (onNotify: () => void) => {
      notify = onNotify;
      return { close };
    });
    let calls = 0;
    const loop = new FanOutLoop({
      fanOut: async () => {
        calls++;
        return idle;
      },
      listen,
      pollIntervalMs: 60_000,
    });
    loop.start();
    await vi.waitFor(() => expect(calls).toBe(1));
    notify();
    await vi.waitFor(() => expect(calls).toBe(2));
    notify();
    await vi.waitFor(() => expect(calls).toBe(3));
    await loop.stop();
    expect(listen).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);

    const failing = harness([idle, idle], { listen: async () => Promise.reject(new Error("no listener")) });
    failing.loop.start();
    await vi.waitFor(() => expect(failing.fanOut).toHaveBeenCalledTimes(2));
    await failing.loop.stop();
    expect(failing.events.some((event) => event.type === "listen_failed")).toBe(true);
  });

  it("stops promptly while waiting", async () => {
    const loop = new FanOutLoop({ fanOut: async () => idle, pollIntervalMs: 3_600_000 });
    loop.start();
    const started = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await loop.stop();
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});

describe("backoffDelay", () => {
  it("doubles up to the cap, scaled by the jitter", () => {
    expect([1, 2, 3, 4, 10].map((n) => backoffDelay(n, 1_000, 30_000, () => 1))).toEqual([
      1_000, 2_000, 4_000, 8_000, 30_000,
    ]);
    expect(backoffDelay(3, 1_000, 30_000, () => 0.5)).toBe(2_000);
    expect(backoffDelay(3, 1_000, 30_000, () => 0)).toBe(0);
  });
});
