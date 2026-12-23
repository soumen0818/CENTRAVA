// The processor loop (plan P4-T05, indexer-and-processing.md §3): Stage 2 runs one worker per network
// for strict chain order. Every indexer instance runs this loop, but only the one holding the
// network's processor lease (an advisory lock, like a stream lease) processes; the others wait and
// take over within one lease retry interval when it dies.
//
// While it holds the lease the loop drains the queue (`processPendingEvents`), then waits for a
// `chain_events` notification from TX1 or the poll interval, whichever comes first. An event that
// must be retried, or an error such as a lost database connection, makes it back off (exponential,
// full jitter, capped) before trying again.
import type { ProcessBatchResult } from "@centrava/db";
import { backoffDelay } from "@centrava/stellar";
import { abortableSleep } from "../ingest/ingest-worker.js";

export interface ProcessorLease {
  readonly held: boolean;
  release(): Promise<void>;
}

export interface Listening {
  close(): Promise<void>;
}

export type ProcessorEvent =
  | { readonly type: "acquired" }
  | { readonly type: "lost"; readonly reason: string }
  | { readonly type: "released" }
  | { readonly type: "batch"; readonly result: ProcessBatchResult }
  | {
      readonly type: "retry";
      readonly eventId: string;
      readonly attempts: number;
      readonly error: string;
      readonly delayMs: number;
    }
  | { readonly type: "error"; readonly error: unknown; readonly delayMs: number }
  | { readonly type: "listen_failed"; readonly error: unknown }
  | { readonly type: "listen_closed"; readonly reason: string };

export interface ProcessorLoopOptions {
  /** Takes the network's processor lease; null when another instance holds it. */
  acquire(onLost: (reason: string) => void): Promise<ProcessorLease | null>;
  /** Processes pending events until the queue is empty, an event must be retried, or a batch limit. */
  process(signal: AbortSignal): Promise<ProcessBatchResult>;
  /** Subscribes to new-event notifications. Optional: without it the loop only polls. */
  listen?(onNotify: () => void, onClosed: (reason: string) => void): Promise<Listening>;
  /** Longest wait between looks at an empty queue. Default 1 s. */
  readonly pollIntervalMs?: number;
  /** How often a standby tries to take the lease. Default 10 s. */
  readonly leaseRetryMs?: number;
  /** Backoff after a failure: first ceiling and cap. Defaults 1 s and 30 s. */
  readonly retryBaseMs?: number;
  readonly retryMaxMs?: number;
  readonly onEvent?: (event: ProcessorEvent) => void;
  /** Injected in tests. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly random?: () => number;
}

/** A latch: `notify` wakes the current `wait`, or the next one if nobody is waiting yet. */
class Wakeup {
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

export class ProcessorLoop {
  readonly #options: ProcessorLoopOptions;
  readonly #stop = new AbortController();
  #done: Promise<void> | undefined;
  #held = false;

  constructor(options: ProcessorLoopOptions) {
    this.#options = options;
  }

  /** True while this instance holds the processor lease. */
  get held(): boolean {
    return this.#held;
  }

  start(): void {
    this.#done ??= this.#run();
  }

  /** Stops processing (the current event's transaction finishes first) and releases the lease. */
  async stop(): Promise<void> {
    this.#stop.abort();
    await this.#done;
  }

  #emit(event: ProcessorEvent): void {
    this.#options.onEvent?.(event);
  }

  #sleep(ms: number, signal: AbortSignal): Promise<void> {
    return (this.#options.sleep ?? abortableSleep)(ms, signal);
  }

  async #run(): Promise<void> {
    const stop = this.#stop.signal;
    while (!stop.aborted) {
      const lost = new AbortController();
      let lease: ProcessorLease | null;
      try {
        lease = await this.#options.acquire((reason) => {
          this.#emit({ type: "lost", reason });
          lost.abort();
        });
      } catch (error) {
        const delayMs = this.#options.leaseRetryMs ?? 10_000;
        this.#emit({ type: "error", error, delayMs });
        await this.#sleep(delayMs, stop);
        continue;
      }
      if (lease === null) {
        await this.#sleep(this.#options.leaseRetryMs ?? 10_000, stop);
        continue;
      }
      this.#held = true;
      this.#emit({ type: "acquired" });
      try {
        await this.#work(AbortSignal.any([stop, lost.signal]));
      } finally {
        this.#held = false;
        if (lease.held) await lease.release();
        this.#emit({ type: "released" });
      }
    }
  }

  async #work(signal: AbortSignal): Promise<void> {
    const options = this.#options;
    const wakeup = new Wakeup();
    let listening: Listening | undefined;
    const listen = async () => {
      if (options.listen === undefined || listening !== undefined) return;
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
    const backoff = () => {
      failures++;
      return backoffDelay(failures, {
        baseDelayMs: options.retryBaseMs ?? 1_000,
        maxDelayMs: options.retryMaxMs ?? 30_000,
        random: options.random ?? Math.random,
      });
    };

    await listen();
    try {
      while (!signal.aborted) {
        // Notifications from now on may be about events this batch does not see: they wake the next wait.
        wakeup.clear();
        let result: ProcessBatchResult;
        try {
          result = await options.process(signal);
        } catch (error) {
          const delayMs = backoff();
          this.#emit({ type: "error", error, delayMs });
          await this.#sleep(delayMs, signal);
          continue;
        }
        if (result.processed + result.ignored + result.failed > 0) this.#emit({ type: "batch", result });
        if (result.retry !== undefined) {
          const delayMs = backoff();
          this.#emit({ type: "retry", ...result.retry, delayMs });
          await this.#sleep(delayMs, signal);
          continue;
        }
        failures = 0;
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
