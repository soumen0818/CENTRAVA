import { Controller, Get } from "@nestjs/common";

export interface HealthResponse {
  status: "ok";
}

export interface ReadinessResponse {
  status: "ready";
  checks: Record<string, "ok">;
}

/**
 * Liveness (`/healthz`): the process is up. Readiness (`/readyz`): it can serve traffic.
 * Readiness gains real dependency checks (database, Stellar RPC) when those arrive (P2–P5).
 */
@Controller()
export class HealthController {
  @Get("healthz")
  healthz(): HealthResponse {
    return { status: "ok" };
  }

  @Get("readyz")
  readyz(): ReadinessResponse {
    return { status: "ready", checks: {} };
  }
}
