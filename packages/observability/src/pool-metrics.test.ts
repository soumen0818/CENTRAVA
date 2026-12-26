import { expect, it } from "vitest";
import { createMetricsRegistry } from "./metrics.js";
import { registerPoolMetrics } from "./pool-metrics.js";

it("reads each pool when it is scraped", async () => {
  const registry = createMetricsRegistry("test");
  let waiting = 0;
  registerPoolMetrics(registry, { app: () => ({ max: 10, total: 6, idle: 2, waiting }) });
  waiting = 3;
  const text = await registry.metrics();
  expect(text).toContain('centrava_db_pool_busy_connections{pool="app",service="test"} 4');
  expect(text).toContain('centrava_db_pool_max_connections{pool="app",service="test"} 10');
  expect(text).toContain('centrava_db_pool_waiting_requests{pool="app",service="test"} 3');
});
