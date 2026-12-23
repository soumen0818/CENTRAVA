import { getHealth, getReadiness, type RouteOutput } from "@centrava/schemas";
import { Controller } from "@nestjs/common";
import { Route } from "../http/route.js";

/**
 * Liveness (`/healthz`): the process is up. Readiness (`/readyz`): it can serve traffic.
 * Readiness gains real dependency checks (database) when the API starts using them (P5-T02).
 */
@Controller()
export class HealthController {
  @Route(getHealth)
  healthz(): RouteOutput<typeof getHealth> {
    return { status: "ok" };
  }

  @Route(getReadiness)
  readyz(): RouteOutput<typeof getReadiness> {
    return { status: "ready", checks: {} };
  }
}
