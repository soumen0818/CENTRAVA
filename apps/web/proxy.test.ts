import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { config, needsSession, proxy } from "./proxy";

const page = "http://localhost:3000/acme/testnet/deposits?status=credited";

describe("the sign-in redirect", () => {
  it("sends a visitor without a session cookie to sign in, remembering the page", () => {
    const response = proxy(new NextRequest(page));
    expect(response.status).toBe(307);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/sign-in");
    expect(location.searchParams.get("next")).toBe("/acme/testnet/deposits?status=credited");
  });

  it("lets a session cookie through (http and https names) and overwrites a forged path header", () => {
    for (const name of ["centrava.session_token", "__Secure-centrava.session_token"]) {
      const response = proxy(
        new NextRequest(page, { headers: { cookie: `${name}=x`, "x-centrava-requested-path": "/forged" } }),
      );
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("x-middleware-request-x-centrava-requested-path")).toBe(
        "/acme/testnet/deposits?status=credited",
      );
    }
  });
});

describe("the documentation", () => {
  it("is answered by its own server, which does not learn who is signed in", () => {
    const response = proxy(
      new NextRequest("http://localhost:3000/docs/api/search?query=vault", {
        headers: { cookie: "centrava.session_token=x", authorization: "Bearer x", accept: "text/html" },
      }),
    );
    expect(response.headers.get("x-middleware-rewrite")).toBe("http://localhost:3001/docs/api/search?query=vault");
    const forwarded = response.headers.get("x-middleware-override-headers")?.split(",");
    expect(forwarded).toContain("accept");
    expect(forwarded).not.toContain("cookie");
    expect(forwarded).not.toContain("authorization");
  });
});

describe("the Content-Security-Policy", () => {
  const policyOf = (path: string) =>
    proxy(new NextRequest(`http://localhost:3000${path}`)).headers.get("content-security-policy") ?? "";

  it("lets only scripts with this request's nonce run, and no other site frame a page", () => {
    const [first, second] = [policyOf("/sign-in"), policyOf("/sign-in")];
    const nonce = /script-src 'self' 'nonce-([A-Za-z0-9+/=]{24})' 'strict-dynamic';/.exec(first)?.[1];
    expect(nonce).toBeDefined();
    expect(second).not.toContain(nonce);
    expect(first).toContain("frame-ancestors 'none'");
    expect(first).toContain("object-src 'none'");
    expect(first).not.toMatch(/script-src[^;]*'unsafe-(inline|eval)'/);
  });

  it("reaches the page renderer, whatever the visitor sent", () => {
    const response = proxy(
      new NextRequest("http://localhost:3000/", { headers: { "content-security-policy": "x", "x-nonce": "forged" } }),
    );
    const policy = response.headers.get("content-security-policy");
    expect(response.headers.get("x-middleware-request-content-security-policy")).toBe(policy);
    expect(policy).toContain(`'nonce-${response.headers.get("x-middleware-request-x-nonce")}'`);
    expect(policy).not.toContain("forged");
  });

  it("runs for every page, but not for the API proxy or Next's files", () => {
    // Next anchors matchers at both ends.
    const matcher = new RegExp(`^${config.matcher[0]}$`);
    for (const path of ["/", "/sign-in", "/acme/testnet/overview", "/docs", "/any.html"])
      expect(matcher.test(path)).toBe(true);
    for (const path of ["/api/v1/deposits", "/_next/static/chunks/a.js"]) expect(matcher.test(path)).toBe(false);
  });
});

describe("which pages need a session", () => {
  it.each([
    "/",
    "/product",
    "/developers",
    "/security",
    "/about",
    "/terms",
    "/privacy",
    "/sign-in",
    "/sign-up",
    "/forgot-password",
    "/reset-password",
    "/sitemap.xml",
    "/healthz",
  ])("%s is open", (path) => expect(needsSession(path)).toBe(false));
  it.each([
    "/dashboard",
    "/onboarding/organization",
    "/invitations/inv_1",
    "/acme/testnet/overview",
    "/about-us/testnet/overview",
    "/docs-team/testnet/overview",
    "/product-co/testnet/overview",
    "/sign-in-labs/testnet/overview",
  ])("%s is guarded", (path) => expect(needsSession(path)).toBe(true));
});
