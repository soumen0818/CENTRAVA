import { Controller, Get, HttpCode, HttpStatus, Inject, Optional, Res } from "@nestjs/common";
import type { Readiness } from "../metrics/indexer-monitor.js";
import { READINESS, type ReadinessSource } from "./readiness.js";

/** The part of the HTTP response used here (Express underneath; no need for its types). */
interface StatusResponse {
  status(code: number): unknown;
}

export interface HealthResponse {
  status: "ok";
}

export type ReadinessResponse =
  | { status: "ready"; checks: Record<string, string>; role?: Readiness["role"]; lagLedgers?: Record<string, number> }
  | {
      status: "not_ready";
      checks: Record<string, string>;
      role: Readiness["role"];
      lagLedgers: Record<string, number>;
    };

/**
 * Liveness (`/healthz`): the process is up; nothing else, so a slow database never gets the
 * process restarted. Readiness (`/readyz`, indexer-and-processing §8): database and RPC
 * reachable, a fresh sample, and every stream this instance holds within the lag limit. A standby
 * holding no lease is ready, so rolling deploys can start the new instance before the old one stops.
 */
@Controller()
export class HealthController {
  constructor(@Optional() @Inject(READINESS) private readonly source?: ReadinessSource) {}

  @Get("healthz")
  healthz(): HealthResponse {
    return { status: "ok" };
  }

  @Get("readyz")
  @HttpCode(HttpStatus.OK)
  readyz(@Res({ passthrough: true }) res: StatusResponse): ReadinessResponse {
    if (this.source === undefined) return { status: "ready", checks: {} };
    const { ready, checks, role, lagLedgers } = this.source.readiness();
    if (!ready) res.status(HttpStatus.SERVICE_UNAVAILABLE);
    return { status: ready ? "ready" : "not_ready", checks, role, lagLedgers };
  }
}
