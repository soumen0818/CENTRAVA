// Every route of the public API, in the order they appear in the reference. The API refuses to
// start a route that is not listed here, and every route listed here must be mounted (meta-test).
import type { RouteContract } from "../contract/route.js";
import { createApiKey, listApiKeys, revokeApiKey } from "./api-keys.js";
import { getHealth, getReadiness } from "./health.js";
import { getAuthContext } from "./whoami.js";

export {
  ApiKeyListSchema,
  ApiKeySchema,
  CreatedApiKeySchema,
  createApiKey,
  listApiKeys,
  revokeApiKey,
} from "./api-keys.js";
export { getHealth, getReadiness, HealthSchema, ReadinessSchema } from "./health.js";
export { AuthContextSchema, getAuthContext } from "./whoami.js";

export const ROUTES: readonly RouteContract[] = [
  getAuthContext,
  createApiKey,
  listApiKeys,
  revokeApiKey,
  getHealth,
  getReadiness,
];

/** Reference sections, in order, with the description shown at the top of each. */
export const ROUTE_TAGS: readonly { name: string; description: string }[] = [
  {
    name: "Authentication",
    description:
      "Send an API key as `Authorization: Bearer ck_test_…` (server to server). The dashboard uses a session cookie and `Centrava-Environment`. Sign-up, sign-in and sessions live under `/v1/auth` and follow Better Auth's protocol; they are not listed here.",
  },
  {
    name: "API keys",
    description:
      "Keys for server-to-server calls. Managed from the dashboard (a signed-in member), never with another key.",
  },
  { name: "Health", description: "Probes for load balancers and orchestrators." },
];
