// The dashboard's typed API client, generated from the OpenAPI contract (`@centrava/sdk/api`).
// The browser calls the API through the dashboard's same-origin `/api` proxy (ADR-0015), so the
// session cookie is first-party and sent by the browser itself; no API key or token lives here.
// Dashboard sessions must name the environment they act in on every request.
import { type Client, createClient, type Environment } from "@centrava/sdk/api";

/** Where the dashboard proxies API calls (`/api/v1/...` → the API's `/v1/...`). */
export const API_PROXY_PATH = "/api";

export interface DashboardClientOptions {
  /** The dashboard's own origin. Leave it out in the browser (relative URLs, same origin). */
  origin?: string;
  fetch?: typeof globalThis.fetch;
}

export function createDashboardClient(environment: Environment, options: DashboardClientOptions = {}): Client {
  return createClient({
    baseUrl: `${options.origin ?? ""}${API_PROXY_PATH}`,
    credentials: "same-origin",
    headers: { "Centrava-Environment": environment },
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
}
