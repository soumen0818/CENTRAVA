// The dispatch loop (P6-T05): keeps up to `concurrency` delivery attempts running.
//
// Whenever a slot is free it claims that many due deliveries and starts them; it does not wait for a
// whole batch, so one slow receiver (up to the 10 s deadline) holds one slot, not the worker. When
// nothing is due it waits for the poll interval, a finished attempt, or `notify()` (the fan-out
// calls it after creating deliveries). After a failed claim it backs off like the fan-out does.
// `stop()` claims nothing more and waits for the attempts in flight, so each one is recorded.
import { abortableSleep, backoffDelay, Wakeup } from "../fan-out/fan-out-loop.js";

export type DispatchEvent<R> =
  | { readonly type: "attempt"; readonly report: R }
  | { readonly type: "attempt_error"; readonly error: unknown }
  | { readonly type: "claim_error"; readonly error: unknown; readonly delayMs: number };

export interface DispatchLoopOptions<T, R> {
  /** Leases up to `limit` due deliveries. */
  claim(limit: number): Promise<readonly T[]>;
  /** Sends one and records the result; a rejection leaves the lease to expire. */
  attempt(delivery: T): Promise<R>;
  /** Attempts in flight at once in this process. Default 20. */
  readonly concurrency?: number;
  /** Longest wait between looks when nothing is due. Default 1 s. */
  readonly pollIntervalMs?: number;
  readonly retryBaseMs?: number;
  readonly retryMaxMs?: number;
  readonly onEvent?: (event: DispatchEvent<R>) => void;
  /** Called with the number of attempts in flight whenever it changes. */
  readonly onInFlight?: (count: number) => void;
  /** Injected in tests. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly random?: () => number;
}

export const DEFAULT_DISPATCH_CONCURRENCY = 20;

export class DispatchLoop<T, R> {
  readonly #options: DispatchLoopOptions<T, R>;
  readonly #stop = new AbortController();
  readonly #wakeup = new Wakeup();
  readonly #inFlight = new Set<Promise<void>>();
  #done: Promise<void> | undefined;

  constructor(options: DispatchLoopOptions<T, R>) {
    const concurrency = options.concurrency ?? DEFAULT_DISPATCH_CONCURRENCY;
    if (!Number.isInteger(concurrency) || concurrency < 1)
      throw new RangeError("concurrency must be a positive integer");
    this.#options = options;
  }

  start(): void {
    this.#done ??= this.#run();
  }

  /** New deliveries may be due: look now instead of at the next poll. */
  notify(): void {
    this.#wakeup.notify();
  }

  /** Claims nothing more and waits for the attempts in flight. */
  async stop(): Promise<void> {
    this.#stop.abort();
    await this.#done;
    await Promise.allSettled([...this.#inFlight]);
  }

  #emit(event: DispatchEvent<R>): void {
    this.#options.onEvent?.(event);
  }

  #sleep(ms: number, signal: AbortSignal): Promise<void> {
    return (this.#options.sleep ?? abortableSleep)(ms, signal);
  }

  #launch(delivery: T): void {
    const task: Promise<void> = this.#options
      .attempt(delivery)
      .then(
        (report) => this.#emit({ type: "attempt", report }),
        (error: unknown) => this.#emit({ type: "attempt_error", error }),
      )
      .finally(() => {
        this.#inFlight.delete(task);
        this.#options.onInFlight?.(this.#inFlight.size);
        this.#wakeup.notify(); // a slot is free
      });
    this.#inFlight.add(task);
    this.#options.onInFlight?.(this.#inFlight.size);
  }

  async #run(): Promise<void> {
    const options = this.#options;
    const signal = this.#stop.signal;
    const concurrency = options.concurrency ?? DEFAULT_DISPATCH_CONCURRENCY;
    let failures = 0;
    while (!signal.aborted) {
      this.#wakeup.clear();
      const free = concurrency - this.#inFlight.size;
      if (free > 0) {
        let claimed: readonly T[];
        try {
          claimed = await options.claim(free);
        } catch (error) {
          failures++;
          const delayMs = backoffDelay(
            failures,
            options.retryBaseMs ?? 1_000,
            options.retryMaxMs ?? 30_000,
            options.random ?? Math.random,
          );
          this.#emit({ type: "claim_error", error, delayMs });
          await this.#sleep(delayMs, signal);
          continue;
        }
        failures = 0;
        for (const delivery of claimed) this.#launch(delivery);
        // Every free slot filled: more may be due, so look again at once (a slot freeing up wakes us).
        if (claimed.length === free) continue;
      }
      await this.#wakeup.wait(options.pollIntervalMs ?? 1_000, signal, (ms, s) => this.#sleep(ms, s));
    }
  }
}
