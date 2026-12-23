import type { AuthDatabase } from "@centrava/db";
import { getHealth, getReadiness, type RouteOutput } from "@centrava/schemas";
import { Controller, Inject } from "@nestjs/common";
import { AUTH_DATABASE } from "../auth/tokens.js";
import { ApiError } from "../http/api-error.js";
import { Route } from "../http/route.js";

/** A dependency that does not answer within this time makes the process not ready. */
const CHECK_TIMEOUT_MS = 2_000;

async function withinTimeout(check: Promise<void>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), CHECK_TIMEOUT_MS);
  });
  try {
    return await Promise.race([check.then(() => true), timeout]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Liveness (`/healthz`): the process is up. Readiness (`/readyz`): it can serve traffic, which
 * today means its database answers (through the auth pool, the API's only one so far).
 */
@Controller()
export class HealthController {
  constructor(@Inject(AUTH_DATABASE) private readonly database: AuthDatabase) {}

  @Route(getHealth)
  healthz(): RouteOutput<typeof getHealth> {
    return { status: "ok" };
  }

  @Route(getReadiness)
  async readyz(): Promise<RouteOutput<typeof getReadiness>> {
    if (!(await withinTimeout(this.database.ping()))) {
      // Generic on purpose: probes are unauthenticated.
      throw new ApiError("service_unavailable", "A dependency of this process is not available.");
    }
    return { status: "ready", checks: { database: "ok" } };
  }
}
