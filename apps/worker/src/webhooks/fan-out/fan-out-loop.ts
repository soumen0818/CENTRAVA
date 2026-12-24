// The fan-out loop (P6-T04, webhooks.md §1): turns queued outbox events into deliveries.
//
// It drains the queue batch by batch, then waits for a `webhook_fanout` notification (sent by the
// trigger when an event commits) or the poll interval, whichever comes first. A notification is
// only a hint: polling covers a lost one or a dropped listener, at the cost of one interval. No
// lease is needed: batches are claimed with SKIP LOCKED, so every worker instance can run this loop
// at once. After a failure (a lost database connection, say) it backs off, exponentially with full
// jitter, before trying again.
import type { FanOutResult } from "@centrava/db";

export interface Listening {
  close(): Promise<void>;
}

export type FanOutEvent =
  | { readonly type: "batch"; readonly events: number; readonly deliveries: number }
  | { readonly type: "error"; readonly error: unknown; readonly delayMs: number }
  | { readonly type: "listen_failed"; readonly error: unknown }
  | { readonly type: "listen_closed"; readonly reason: string };

export interface FanOutLoopOptions {
  /** Fans out one batch of queued events. */
  fanOut(): Promise<FanOutResult>;
  /** Subscribes to new-event notifications. Optional: without it the loop only polls. */
  listen?(onNotify: () => void, onClosed: (reason: string) => void): Promise<Listening>;
  /** Longest wait between looks at an empty queue. Default 1 s. */
  readonly pollIntervalMs?: number;
  /** Backoff after a failure: first ceiling and cap. Defaults 1 s and 30 s. */
  readonly retryBaseMs?: number;
  readonly retryMaxMs?: number;
  readonly onEvent?: (event: FanOutEvent) => void;
  /** Injected in tests. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly random?: () => number;
}

/** Resolves after `ms`, or at once when the signal aborts (never rejects). */
export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/** Exponential backoff with full jitter: a random delay up to min(cap, base · 2^(failures − 1)). */
export function backoffDelay(failures: number, baseMs: number, maxMs: number, random: () => number): number {
  const ceiling = Math.min(maxMs, baseMs * 2 ** Math.max(0, failures - 1));
  return Math.round(ceiling * random());
}

/** A latch: `notify` wakes the current `wait`, or the next one if nobody is waiting yet. */
export class Wakeup {
  #pending = false;
  #wake: (() => void) | undefined;

  notify(): void {
    this.#pending = true;
    this.#wake?.();
  }

  clear(): void {
    this.#pending = false;
  }

  wait(ms: number, signal: AbortSignal, sleep: (ms: number, signal: AbortSignal) => Promise<void>): Promise<void> {
    if (this.#pending || signal.aborted) return Promise.resolve();
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    this.#wake = () => controller.abort();
    return sleep(ms, controller.signal).finally(() => {
      this.#wake = undefined;
      signal.removeEventListener("abort", onAbort);
    });
  }
}

export class FanOutLoop {
  readonly #options: FanOutLoopOptions;
  readonly #stop = new AbortController();
  #done: Promise<void> | undefined;

  constructor(options: FanOutLoopOptions) {
    this.#options = options;
  }

  start(): void {
    this.#done ??= this.#run();
  }

  /** Stops after the current batch (its transaction finishes first). */
  async stop(): Promise<void> {
    this.#stop.abort();
    await this.#done;
  }

  #emit(event: FanOutEvent): void {
    this.#options.onEvent?.(event);
  }

  #sleep(ms: number, signal: AbortSignal): Promise<void> {
    return (this.#options.sleep ?? abortableSleep)(ms, signal);
  }

  async #run(): Promise<void> {
    const options = this.#options;
    const signal = this.#stop.signal;
    const wakeup = new Wakeup();
    let listening: Listening | undefined;
    const listen = async () => {
      if (options.listen === undefined || listening !== undefined || signal.aborted) return;
      try {
        listening = await options.listen(
          () => wakeup.notify(),
          (reason) => {
            listening = undefined;
            this.#emit({ type: "listen_closed", reason });
          },
        );
      } catch (error) {
        this.#emit({ type: "listen_failed", error });
      }
    };

    let failures = 0;
    await listen();
    try {
      while (!signal.aborted) {
        // Notifications from now on may be about events this batch does not see: they wake the next wait.
        wakeup.clear();
        let result: FanOutResult;
        try {
          result = await options.fanOut();
        } catch (error) {
          failures++;
          const delayMs = backoffDelay(
            failures,
            options.retryBaseMs ?? 1_000,
            options.retryMaxMs ?? 30_000,
            options.random ?? Math.random,
          );
          this.#emit({ type: "error", error, delayMs });
          await this.#sleep(delayMs, signal);
          continue;
        }
        failures = 0;
        if (result.events > 0) this.#emit({ type: "batch", events: result.events, deliveries: result.deliveries });
        if (result.idle) {
          await listen(); // reconnect a dropped listener; polling covers the gap meanwhile
          await wakeup.wait(options.pollIntervalMs ?? 1_000, signal, (ms, s) => this.#sleep(ms, s));
        }
      }
    } finally {
      await listening?.close();
    }
  }
}
