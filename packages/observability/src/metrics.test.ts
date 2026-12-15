import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { createMetricsRegistry, startMetricsServer } from "./metrics.js";

describe("metrics", () => {
  it("exposes default metrics with the centrava_ prefix and service label on /metrics", async () => {
    const registry = createMetricsRegistry("api");
    const server = await startMetricsServer(registry, 0, "127.0.0.1");
    try {
      const { port } = server.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}/metrics`);
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body).toContain("centrava_process_cpu_user_seconds_total");
      expect(body).toContain('service="api"');
      expect((await fetch(`http://127.0.0.1:${port}/other`)).status).toBe(404);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
