// Probes for load balancers and orchestrators. They sit at the root, outside `/v1`, and need no
// authentication.
import { z } from "zod";
import { defineRoute } from "../contract/route.js";

export const HealthSchema = z
  .object({ status: z.literal("ok") })
  .meta({ id: "Health", description: "The process is up." });

export const ReadinessSchema = z
  .object({
    status: z.literal("ready"),
    checks: z.record(z.string(), z.literal("ok")).meta({ description: "Result per dependency check." }),
  })
  .meta({ id: "Readiness", description: "The process can serve traffic." });

export const getHealth = defineRoute({
  operationId: "getHealth",
  method: "get",
  path: "/healthz",
  tag: "Health",
  summary: "Liveness probe",
  description: "Returns 200 while the process is running. Use it to restart a stuck process.",
  access: { public: "probe for load balancers and orchestrators" },
  rateLimit: { exempt: "orchestrators call it every few seconds from one address" },
  response: { status: 200, description: "The process is up.", schema: HealthSchema },
});

export const getReadiness = defineRoute({
  operationId: "getReadiness",
  method: "get",
  path: "/readyz",
  tag: "Health",
  summary: "Readiness probe",
  description:
    "Returns 200 when the process can serve traffic (its database answers). Use it to decide where to route requests.",
  access: { public: "probe for load balancers and orchestrators" },
  rateLimit: { exempt: "orchestrators call it every few seconds from one address" },
  response: { status: 200, description: "The process can serve traffic.", schema: ReadinessSchema },
  errors: ["service_unavailable"],
});
