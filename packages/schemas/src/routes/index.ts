// Every route of the public API, in the order they appear in the reference. The API refuses to
// start a route that is not listed here, and every route listed here must be mounted (meta-test).
import type { RouteContract } from "../contract/route.js";
import { getHealth, getReadiness } from "./health.js";

export { getHealth, getReadiness, HealthSchema, ReadinessSchema } from "./health.js";

export const ROUTES: readonly RouteContract[] = [getHealth, getReadiness];

/** Reference sections, in order, with the description shown at the top of each. */
export const ROUTE_TAGS: readonly { name: string; description: string }[] = [
  { name: "Health", description: "Probes for load balancers and orchestrators." },
];
