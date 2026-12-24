// Runs waiting reconciliations (P8-T02): a few slots, each executing one run at a time, so a run
// that waits for the indexer does not hold up the others. Every worker instance may run this loop:
// runs are claimed with SKIP LOCKED and a lease.
import { abortableSleep, backoffDelay } from "../webhooks/fan-out/fan-out-loop.js";
import type { RunReport } from "./reconciliation-runner.js";

export type ReconciliationEvent =
  | { readonly type: "run"; readonly report: RunReport }
  | { readonly type: "error"; readonly error: unknown; readonly delayMs: number };

export interface ReconciliationLoopOptions {
  runNext(signal: AbortSignal): Promise<RunReport | null>;
  readonly onEvent: (event: ReconciliationEvent) => void;
  /** Runs at the same time in this instance. Default 4. */
  readonly slots?: number;
  /** Pause when nothing is waiting. Default 2 s. */
  readonly pollIntervalMs?: number;
  /** Backoff after a failure: first ceiling and cap. Defaults 1 s and 30 s. */
  readonly retryBaseMs?: number;
  readonly retryMaxMs?: number;
}

export class ReconciliationLoop {
  readonly #options: ReconciliationLoopOptions;
  readonly #stop = new AbortController();
  #done: Promise<unknown> | undefined;

  constructor(options: ReconciliationLoopOptions) {
    this.#options = options;
  }

  start(): void {
    this.#done ??= Promise.all(Array.from({ length: this.#options.slots ?? 4 }, () => this.#slot()));
  }

  /** Stops soon: a run that is still waiting is given back for another worker. */
  async stop(): Promise<void> {
    this.#stop.abort();
    await this.#done;
  }

  async #slot(): Promise<void> {
    const { runNext, onEvent, pollIntervalMs = 2_000, retryBaseMs = 1_000, retryMaxMs = 30_000 } = this.#options;
    const { signal } = this.#stop;
    let failures = 0;
    while (!signal.aborted) {
      let report: RunReport | null;
      try {
        report = await runNext(signal);
      } catch (error) {
        // Never a zero pause: a database that is away must not be asked in a tight loop.
        const delayMs = Math.max(100, backoffDelay(++failures, retryBaseMs, retryMaxMs, Math.random));
        onEvent({ type: "error", error, delayMs });
        await abortableSleep(delayMs, signal);
        continue;
      }
      failures = 0;
      if (report === null) await abortableSleep(pollIntervalMs, signal);
      else onEvent({ type: "run", report });
    }
  }
}
