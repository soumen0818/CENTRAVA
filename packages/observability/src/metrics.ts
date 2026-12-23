// Prometheus metrics. Names use the `centrava_` prefix; labels stay low-cardinality
// (never org IDs on high-volume metrics; docs/operations/observability-and-runbooks.md).
import { createServer, type Server } from "node:http";
import { collectDefaultMetrics, Registry } from "prom-client";

// Metric types for services, so they share this package's prom-client (one registry class).
export { Counter, Gauge, Histogram } from "prom-client";
export type { Registry };

export const METRIC_PREFIX = "centrava_";

export function createMetricsRegistry(service: string): Registry {
  const registry = new Registry();
  registry.setDefaultLabels({ service });
  collectDefaultMetrics({ register: registry, prefix: METRIC_PREFIX });
  return registry;
}

/**
 * Serve `GET /metrics` on its own port. Bind it to an internal interface or network only; it is
 * never exposed publicly. Returns the server so callers can close it on shutdown.
 */
export function startMetricsServer(registry: Registry, port: number, host = "0.0.0.0"): Promise<Server> {
  const server = createServer((req, res) => {
    if (req.method !== "GET" || (req.url ?? "").split("?")[0] !== "/metrics") {
      res.writeHead(404).end();
      return;
    }
    registry
      .metrics()
      .then((body) => {
        res.writeHead(200, { "content-type": registry.contentType }).end(body);
      })
      .catch(() => {
        res.writeHead(500).end();
      });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve(server));
  });
}
