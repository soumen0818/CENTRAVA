// Reconciliation metrics (P8-T02, observability.md). Per instance: sum() them. Labels never name a
// tenant, a destination or an asset; the exception and the run have those.
import { Counter, Histogram, METRIC_PREFIX, type Registry } from "@centrava/observability";
import type { RunReport } from "./reconciliation-runner.js";

export class ReconciliationMetrics {
  readonly #runs: Counter<"result">;
  readonly #duration: Histogram;
  readonly #discrepancies: Counter;
  readonly #errors: Counter;

  constructor(registry: Registry) {
    const registers = [registry];
    this.#runs = new Counter({
      name: `${METRIC_PREFIX}reconciliation_runs_total`,
      help: "Finished reconciliation runs, by result (incomplete and failed runs checked nothing).",
      labelNames: ["result"],
      registers,
    });
    // From zero, so an alert on increase() sees the first one.
    for (const result of ["matched", "discrepancy", "incomplete", "failed"]) this.#runs.inc({ result }, 0);
    this.#duration = new Histogram({
      name: `${METRIC_PREFIX}reconciliation_run_duration_seconds`,
      help: "Time from claiming a reconciliation run to its end, including the wait for the indexer.",
      buckets: [0.5, 1, 2.5, 5, 10, 30, 60, 120, 300],
      registers,
    });
    this.#discrepancies = new Counter({
      name: `${METRIC_PREFIX}reconciliation_discrepancies_total`,
      help: "Destination and asset pairs whose on-chain balance differed from the ledger.",
      registers,
    });
    this.#errors = new Counter({
      name: `${METRIC_PREFIX}reconciliation_errors_total`,
      help: "Unexpected errors while claiming or executing reconciliation runs (retried).",
      registers,
    });
  }

  run(report: RunReport): void {
    switch (report.outcome) {
      case "retrying":
        this.#errors.inc();
        return;
      case "released":
      case "lost":
        return;
    }
    this.#runs.inc({ result: report.outcome });
    this.#duration.observe(report.durationMs / 1_000);
    if (report.outcome === "discrepancy") this.#discrepancies.inc(report.discrepancies);
  }

  error(): void {
    this.#errors.inc();
  }
}
