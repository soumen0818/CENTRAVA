import type { Registry } from "@centrava/observability";
import { Controller, Get, Header, Inject } from "@nestjs/common";
import { METRICS_REGISTRY } from "./tokens.js";

/** Prometheus scrape endpoint. The indexer port is internal-only and never exposed publicly. */
@Controller()
export class MetricsController {
  constructor(@Inject(METRICS_REGISTRY) private readonly registry: Registry) {}

  @Get("metrics")
  @Header("content-type", "text/plain; version=0.0.4; charset=utf-8")
  metrics(): Promise<string> {
    return this.registry.metrics();
  }
}
