import { describe, expect, it, vi } from "vitest";
import { type DispatchEvent, DispatchLoop } from "./dispatch-loop.js";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("DispatchLoop", () => {
  it("fills free slots only, and claims again when an attempt finishes", async () => {
    const queue = ["a", "b", "c", "d", "e"];
    const limits: number[] = [];
    const running = new Map<string, ReturnType<typeof deferred<void>>>();
    const loop = new DispatchLoop<string, string>({
      concurrency: 2,
      pollIntervalMs: 60_000,
      claim: async (limit) => {
        limits.push(limit);
        return queue.splice(0, limit);
      },
      attempt: (id) => {
        const done = deferred<void>();
        running.set(id, done);
        return done.promise.then(() => id);
      },
    });
    loop.start();
    await vi.waitFor(() => expect([...running.keys()]).toEqual(["a", "b"]));
    expect(limits).toEqual([2]); // full: it waits for a free slot, not the poll interval

    running.get("a")?.resolve();
    await vi.waitFor(() => expect([...running.keys()]).toEqual(["a", "b", "c"]));
    expect(limits).toEqual([2, 1]);

    running.get("b")?.resolve();
    running.get("c")?.resolve();
    await vi.waitFor(() => expect(running.size).toBe(5));
    for (const done of running.values()) done.resolve();
    await loop.stop();
  });

  it("waits the poll interval when nothing is due, and wakes early on notify", async () => {
    const sleeps: number[] = [];
    let wake: (() => void) | undefined;
    const claim = vi.fn(async () => [] as string[]);
    const loop = new DispatchLoop<string, string>({
      pollIntervalMs: 1_000,
      claim,
      attempt: async (id) => id,
      sleep: (ms, signal) => {
        sleeps.push(ms);
        return new Promise((resolve) => {
          wake = resolve;
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
      },
    });
    loop.start();
    await vi.waitFor(() => expect(sleeps).toEqual([1_000]));
    expect(claim).toHaveBeenCalledTimes(1);
    loop.notify();
    await vi.waitFor(() => expect(claim).toHaveBeenCalledTimes(2));
    expect(wake).toBeDefined();
    await loop.stop();
  });

  it("reports attempts and their failures, and backs off after a failed claim", async () => {
    const events: DispatchEvent<string>[] = [];
    const boom = new Error("database away");
    const results: (string[] | Error)[] = [boom, ["ok", "bad"]];
    let loop: DispatchLoop<string, string> | undefined;
    const sleeps: number[] = [];
    loop = new DispatchLoop<string, string>({
      retryBaseMs: 100,
      random: () => 1,
      claim: async () => {
        const next = results.shift();
        if (next === undefined) {
          void loop?.stop();
          return [];
        }
        if (next instanceof Error) throw next;
        return next;
      },
      attempt: async (id) => {
        if (id === "bad") throw new Error("record failed");
        return `sent ${id}`;
      },
      onEvent: (event) => events.push(event),
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    loop.start();
    await vi.waitFor(() => expect(events).toHaveLength(3));
    await loop.stop();
    expect(events[0]).toEqual({ type: "claim_error", error: boom, delayMs: 100 });
    expect(events.slice(1)).toEqual(
      expect.arrayContaining([
        { type: "attempt", report: "sent ok" },
        { type: "attempt_error", error: expect.any(Error) },
      ]),
    );
    expect(sleeps[0]).toBe(100);
  });

  it("stops claiming at once but waits for attempts in flight", async () => {
    const done = deferred<void>();
    const finished = vi.fn();
    const inFlight: number[] = [];
    let first = true;
    const loop = new DispatchLoop<string, void>({
      claim: async () => {
        if (!first) return [];
        first = false;
        return ["slow"];
      },
      attempt: () => done.promise.then(finished),
      onInFlight: (count) => inFlight.push(count),
    });
    loop.start();
    await vi.waitFor(() => expect(inFlight).toEqual([1]));
    const stopped = loop.stop();
    let resolved = false;
    void stopped.then(() => {
      resolved = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(resolved).toBe(false);
    done.resolve();
    await stopped;
    expect(finished).toHaveBeenCalledOnce();
    expect(inFlight).toEqual([1, 0]);
  });

  it("refuses a concurrency below 1", () => {
    expect(
      () => new DispatchLoop<string, string>({ concurrency: 0, claim: async () => [], attempt: async (id) => id }),
    ).toThrow(RangeError);
  });
});
