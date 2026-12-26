// How many requests the API answers, how, and how fast. The route is the template
// (`/v1/deposits/:id`), never the address, so the number of series stays small and holds no IDs.
import { Histogram, METRIC_PREFIX, type Registry } from "@centrava/observability";
import type { NextFunction, Request, RequestHandler, Response } from "express";

/** `/v1/deposits/:id`; undefined when no route of ours answered. */
export function routeTemplate(request: Request): string | undefined {
  const route: unknown = request.route?.path;
  // Nest's own 404 handler has a catch-all route.
  return typeof route === "string" && route !== "/{*splat}" ? route : undefined;
}

export function httpMetrics(registry: Registry): RequestHandler {
  const duration = new Histogram({
    name: `${METRIC_PREFIX}http_request_duration_seconds`,
    help: "Requests answered by the API, by route template and status code.",
    labelNames: ["method", "route", "status"],
    buckets: [0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
    registers: [registry],
  });
  return (request: Request, response: Response, next: NextFunction) => {
    const started = performance.now();
    // `close` comes after `finish`, and also when the client goes away before the answer.
    response.once("close", () => {
      duration.observe(
        {
          // Anybody can send any method; only the usual ones get a series.
          method: /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(request.method) ? request.method : "other",
          route: routeTemplate(request) ?? "unmatched",
          status: response.writableFinished ? String(response.statusCode) : "aborted",
        },
        (performance.now() - started) / 1_000,
      );
    });
    next();
  };
}
