// `@centrava/sdk/api`: the low-level typed API, generated from the OpenAPI contract (P5-T14).
// One function per operation (`getDeposit`, `listCustomers`, ...), their request, response and
// error types, and the fetch client they run on. The friendlier SDK (P9-T01) is built on top.
//
// Create a client per API key and pass it to every call; do not configure the shared default one:
//
//   const client = createClient({ baseUrl: "https://api.example.com", auth: apiKeyAuth(key) });
//   const { data, error } = await getDeposit({ client, path: { id: "dep_..." } });
import type { Auth } from "./generated/client/index.js";

export type { Client, Config, RequestResult } from "./generated/client/index.js";
export { createClient, createConfig } from "./generated/client/index.js";
export * from "./generated/index.js";

/**
 * Sends an API key as `Authorization: Bearer <key>` and nothing else.
 *
 * Every operation also lists the dashboard's session cookie as an accepted credential. A plain
 * string `auth` would be sent for both schemes, so the key would also travel in a `Cookie`
 * header; this callback answers only the bearer scheme.
 */
export function apiKeyAuth(apiKey: string): (auth: Auth) => string | undefined {
  return (auth) => (auth.type === "http" && auth.scheme === "bearer" ? apiKey : undefined);
}
