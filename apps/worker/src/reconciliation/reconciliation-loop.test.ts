import { createMetricsRegistry } from "@centrava/observability";
import { describe, expect, it, vi } from "vitest";
import { type ReconciliationEvent, ReconciliationLoop } from "./reconciliation-loop.js";
import { ReconciliationMetrics } from "./reconciliation-metrics.js";
import type { RunReport } from "./reconciliation-runner.js";

const base = { run: "r", attempt: 1, durationMs: 1_500 };
const matched: RunReport = { ...base, outcome: "matched", items: 1, discrepancies: 0, snapshotLedger: 9 };

describe("ReconciliationLoop", () => {
  it("looks again at once after a run, and pauses after a failure", async () => {
    const events: ReconciliationEvent[] = [];
    const runNext = vi
      .fn<() => Promise<RunReport | null>>()
      .mockResolvedValueOnce(matched)
      .mockRejectedValueOnce(new Error("database away"))
      .mockResolvedValueOnce(matched)
      .mockResolvedValue(null);
    const loop = new ReconciliationLoop({
      runNext,
      onEvent: (event) => events.push(event),
      slots: 1,
      pollIntervalMs: 60_000,
      retryBaseMs: 1,
    });
    loop.start();
    await vi.waitFor(() => expect(runNext).toHaveBeenCalledTimes(4));
    await loop.stop(); // does not wait for the poll interval
    expect(events.map((event) => event.type)).toEqual(["run", "error", "run"]);
    expect(events[1]).toMatchObject({ delayMs: 100 });
  });
});

describe("ReconciliationMetrics", () => {
  it("counts finished runs and discrepancies; a run given back is not a result", async () => {
    const registry = createMetricsRegistry("worker");
    const metrics = new ReconciliationMetrics(registry);
    metrics.run(matched);
    metrics.run({ ...base, outcome: "discrepancy", items: 3, discrepancies: 2, snapshotLedger: 9 });
    metrics.run({ ...base, outcome: "released" });
    metrics.run({ ...base, outcome: "lost" });
    metrics.run({ ...base, outcome: "retrying", error: new Error("x") });
    metrics.error();
    const text = await registry.metrics();
    const value = (name: string) => new RegExp(`^centrava_${name} (\\d+)$`, "m").exec(text)?.[1];
    expect(value('reconciliation_runs_total\\{result="matched",service="worker"\\}')).toBe("1");
    expect(value('reconciliation_runs_total\\{result="discrepancy",service="worker"\\}')).toBe("1");
    expect(value('reconciliation_runs_total\\{result="failed",service="worker"\\}')).toBe("0");
    expect(value('reconciliation_discrepancies_total\\{service="worker"\\}')).toBe("2");
    expect(value('reconciliation_errors_total\\{service="worker"\\}')).toBe("2");
    expect(value('reconciliation_run_duration_seconds_count\\{service="worker"\\}')).toBe("2");
  });
});
