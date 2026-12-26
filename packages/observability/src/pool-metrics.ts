// How full a service's database connection pools are. A full pool shows as slowness everywhere: requests
// wait for a connection, and nothing in the logs says why.
import { Gauge, type Registry } from "prom-client";
import { METRIC_PREFIX } from "./metrics.js";

/** Structurally the same as @centrava/db's; this package does not depend on it. */
export interface PoolStats {
  readonly max: number;
  readonly total: number;
  readonly idle: number;
  readonly waiting: number;
}

/** Registers the gauges for these pools, by name. Call it once per registry. Read at scrape time. */
export function registerPoolMetrics(registry: Registry, pools: Readonly<Record<string, () => PoolStats>>): void {
  const gauge = (suffix: string, help: string, value: (stats: PoolStats) => number) =>
    new Gauge({
      name: `${METRIC_PREFIX}${suffix}`,
      help,
      labelNames: ["pool"],
      registers: [registry],
      collect() {
        for (const [pool, stats] of Object.entries(pools)) this.set({ pool }, value(stats()));
      },
    });
  gauge("db_pool_busy_connections", "Database connections in use now.", (s) => s.total - s.idle);
  gauge("db_pool_max_connections", "Most database connections the pool may open.", (s) => s.max);
  gauge("db_pool_waiting_requests", "Callers waiting for a free database connection.", (s) => s.waiting);
}
