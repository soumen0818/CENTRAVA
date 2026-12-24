// Executes one reconciliation run (P8-T02, ledger-and-reconciliation.md §6.2):
//
//   claim a run → read every balance from the network, each with the ledger it is true for → wait
//   until the indexer has processed those ledgers → compare, record and finish in one transaction.
//
// A run always ends with a result or a reason. "Could not check" is never reported as "matched",
// and never as a discrepancy either. While it works, the runner keeps renewing the run's lease; if
// the worker dies, the lease expires and another worker starts the run again (nothing was recorded).
import {
  type ClaimedRun,
  claimReconciliationRun,
  completeReconciliationRun,
  endReconciliationRun,
  isTransient,
  loadReconciliationTargets,
  type NetworkId,
  type ReconciliationReading,
  type ReconciliationStatusReason,
  type ReconciliationTarget,
  releaseReconciliationRun,
  renewReconciliationRun,
  type SystemDatabase,
} from "@centrava/db";
import type { ChainBalanceReader } from "@centrava/stellar";
import { abortableSleep } from "../webhooks/fan-out/fan-out-loop.js";

export type RunReport = {
  readonly run: string;
  readonly attempt: number;
  readonly durationMs: number;
} & (
  | {
      readonly outcome: "matched" | "discrepancy";
      readonly items: number;
      readonly discrepancies: number;
      readonly snapshotLedger: number;
    }
  | {
      readonly outcome: "incomplete" | "failed";
      readonly reason: ReconciliationStatusReason;
      readonly error?: unknown;
    }
  /** Shutdown: given back for another worker. */
  | { readonly outcome: "released" }
  /** An unexpected error: given back, to be tried again after a pause. */
  | { readonly outcome: "retrying"; readonly error: unknown }
  /** Another worker took the run over; it reports the result. */
  | { readonly outcome: "lost" }
);

type Outcome = RunReport extends infer R
  ? R extends RunReport
    ? Omit<R, "run" | "attempt" | "durationMs">
    : never
  : never;

export interface ReconciliationRunnerOptions {
  readonly database: SystemDatabase;
  readonly network: NetworkId;
  readonly reader: ChainBalanceReader;
  /** Rejects when the RPC serves another network. Called before the first read, until it passes. */
  readonly verifyNetwork?: () => Promise<unknown>;
  /** How long a claim lasts without a renewal. Default 60 s (renewed every third of it). */
  readonly leaseMs?: number;
  /** How long to wait for the indexer to reach the ledgers of the balances. Default 2 min. */
  readonly catchUpTimeoutMs?: number;
  /** Pause between looks at the indexer's progress. Default 1 s. */
  readonly catchUpPollMs?: number;
  /** Claims of one run before it ends as failed. Default 5. */
  readonly maxAttempts?: number;
  /** Balances read at the same time. Default 4. */
  readonly readConcurrency?: number;
  /** Pause before a run that met an unexpected error is tried again. Default 10 s. */
  readonly retryDelayMs?: number;
}

/** Conflicts with concurrent transactions are normal; this many in a row are not. */
const MAX_TRANSIENT_IN_A_ROW = 5;

function aborted(signal: AbortSignal): Promise<undefined> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve(undefined);
    else signal.addEventListener("abort", () => resolve(undefined), { once: true });
  });
}

export class ReconciliationRunner {
  readonly #options: ReconciliationRunnerOptions;
  #networkVerified = false;

  constructor(options: ReconciliationRunnerOptions) {
    this.#options = options;
  }

  /** Claims and executes one run. Null when none is waiting. */
  async runNext(signal: AbortSignal): Promise<RunReport | null> {
    const { database, network, leaseMs = 60_000 } = this.#options;
    const run = await claimReconciliationRun(database, network, leaseMs);
    if (run === null) return null;
    const started = performance.now();
    const stopRenewing = this.#keepLease(run, leaseMs);
    let outcome: Outcome;
    try {
      outcome = await this.#execute(run, signal);
    } catch (error) {
      outcome = await this.#afterError(run, error, stopRenewing);
    } finally {
      await stopRenewing();
    }
    if (outcome.outcome === "released") await releaseReconciliationRun(database, run);
    return { ...outcome, run: run.id, attempt: run.attempt, durationMs: Math.round(performance.now() - started) };
  }

  async #execute(run: ClaimedRun, signal: AbortSignal): Promise<Outcome> {
    const { database, network, catchUpTimeoutMs = 120_000, catchUpPollMs = 1_000, maxAttempts = 5 } = this.#options;
    // Earlier claims ended without a word (the worker died each time): do not repeat that forever.
    if (run.attempt > maxAttempts) return this.#end(run, "failed", "internal_error");

    const targets = await loadReconciliationTargets(database, run, network);
    if (targets.length === 0) return this.#end(run, "failed", "nothing_to_reconcile");

    let readings: ReconciliationReading[] | undefined;
    try {
      // A slow RPC does not hold up a shutdown: a read changes nothing, so it can be left behind.
      readings = await Promise.race([this.#readBalances(targets, signal), aborted(signal)]);
    } catch (error) {
      return this.#end(run, "failed", "balance_unreadable", error);
    }

    const deadline = performance.now() + catchUpTimeoutMs;
    let transient = 0;
    while (readings !== undefined && !signal.aborted) {
      try {
        const completion = await completeReconciliationRun(database, run, network, readings);
        transient = 0;
        if (completion.status === "completed") {
          const { result, items, discrepancies, snapshotLedger } = completion;
          return { outcome: result, items, discrepancies, snapshotLedger };
        }
        if (completion.status === "lost") return { outcome: "lost" };
        if (completion.status === "halted") return this.#end(run, "incomplete", "indexer_halted");
        if (performance.now() >= deadline) return this.#end(run, "incomplete", "indexer_behind");
      } catch (error) {
        if (!isTransient(error) || ++transient >= MAX_TRANSIENT_IN_A_ROW) throw error;
      }
      await abortableSleep(catchUpPollMs, signal);
    }
    return { outcome: "released" };
  }

  /** Every target's balance, a few at a time. Undefined when stopped before the end. */
  async #readBalances(
    targets: readonly ReconciliationTarget[],
    signal: AbortSignal,
  ): Promise<ReconciliationReading[] | undefined> {
    const { reader, verifyNetwork, readConcurrency = 4 } = this.#options;
    if (!this.#networkVerified) {
      await verifyNetwork?.();
      this.#networkVerified = true;
    }
    const readings = new Array<ReconciliationReading>(targets.length);
    let next = 0;
    let failed = false;
    const readSome = async () => {
      while (!failed && !signal.aborted && next < targets.length) {
        const index = next++;
        const target = targets[index] as ReconciliationTarget;
        try {
          const { balance, ledger } = await reader.readBalance({
            tokenContractId: target.contractId,
            holder: target.address,
          });
          readings[index] = { ...target, balance, ledger };
        } catch (error) {
          failed = true; // one unreadable balance ends the run: the others stop too
          throw error;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(readConcurrency, targets.length) }, readSome));
    return signal.aborted ? undefined : readings;
  }

  async #end(
    run: ClaimedRun,
    status: "incomplete" | "failed",
    reason: ReconciliationStatusReason,
    error?: unknown,
  ): Promise<Outcome> {
    const ended = await endReconciliationRun(this.#options.database, run, status, reason);
    if (!ended) return { outcome: "lost" };
    return { outcome: status, reason, ...(error === undefined ? {} : { error }) };
  }

  /** An unexpected error: try again later, or give up after the last attempt. */
  async #afterError(run: ClaimedRun, error: unknown, stopRenewing: () => Promise<void>): Promise<Outcome> {
    const { database, maxAttempts = 5, retryDelayMs = 10_000 } = this.#options;
    await stopRenewing(); // a late renewal would undo the shorter pause below
    try {
      if (run.attempt >= maxAttempts) return await this.#end(run, "failed", "internal_error", error);
      await releaseReconciliationRun(database, run, retryDelayMs);
    } catch {
      // The database is away: the lease expires by itself. `error` below is the one to report.
    }
    return { outcome: "retrying", error };
  }

  /** Renews the lease until the returned function is called (which waits for a renewal in flight). */
  #keepLease(run: ClaimedRun, leaseMs: number): () => Promise<void> {
    let renewing: Promise<unknown> = Promise.resolve();
    const timer = setInterval(() => {
      // A failed renewal is tried again at the next tick; the fence protects the result anyway.
      renewing = renewReconciliationRun(this.#options.database, run, leaseMs).catch(() => undefined);
    }, leaseMs / 3);
    return async () => {
      clearInterval(timer);
      await renewing;
    };
  }
}
