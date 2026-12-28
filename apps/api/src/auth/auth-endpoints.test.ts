import { createAuthDatabase } from "@centrava/db";
import { afterAll, describe, expect, it } from "vitest";
import { testApiEnv } from "../test-support/env.js";
import { AUTH_ENDPOINTS, isAllowedAuthEndpoint } from "./auth-endpoints.js";
import { createAuth } from "./better-auth.js";
import { EmailOutbox } from "./email/email-outbox.js";

describe("isAllowedAuthEndpoint", () => {
  it("allows the listed method and path only", () => {
    expect(isAllowedAuthEndpoint("POST", "/sign-in/email")).toBe(true);
    expect(isAllowedAuthEndpoint("GET", "/sign-in/email")).toBe(false);
    expect(isAllowedAuthEndpoint("POST", "/sign-in/email/")).toBe(false);
    expect(isAllowedAuthEndpoint("POST", "/delete-user")).toBe(false);
    expect(isAllowedAuthEndpoint("POST", "/organization/delete")).toBe(false);
    expect(isAllowedAuthEndpoint("POST", "/organization/update-member-role")).toBe(false);
  });

  it("matches reset-password tokens strictly", () => {
    expect(isAllowedAuthEndpoint("GET", "/reset-password/AbC_12-x")).toBe(true);
    expect(isAllowedAuthEndpoint("GET", "/reset-password/")).toBe(false);
    expect(isAllowedAuthEndpoint("GET", "/reset-password/a/b")).toBe(false);
    expect(isAllowedAuthEndpoint("GET", "/reset-password/a.b")).toBe(false);
  });
});

describe("the allow-list and the installed Better Auth", () => {
  // No query runs: the pool connects lazily (to a closed port in the test environment).
  const env = testApiEnv();
  const database = createAuthDatabase({ url: env.DATABASE_URL_AUTH, applicationName: "test" });
  afterAll(() => database.close());
  const auth = createAuth({
    env,
    database: database.drizzle,
    email: new EmailOutbox({ send: async () => undefined }),
    audit: { recordForUser: async () => undefined, recordForOrganization: async () => undefined },
  });
  const served = Object.values(auth.api as Record<string, { path?: string; options?: { method?: string | string[] } }>)
    .filter((endpoint) => typeof endpoint.path === "string")
    .flatMap((endpoint) => {
      const methods = endpoint.options?.method ?? [];
      return (Array.isArray(methods) ? methods : [methods]).map((method) => ({
        method,
        path: endpoint.path as string,
      }));
    });

  it("lists only endpoints that Better Auth really serves, with the right method", () => {
    for (const allowed of AUTH_ENDPOINTS) {
      const path = typeof allowed.path === "string" ? allowed.path : "/reset-password/:token";
      expect(served, `${allowed.method} ${path}`).toContainEqual({ method: allowed.method, path });
    }
  });
});
