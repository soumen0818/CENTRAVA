import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { config, proxy } from "./proxy";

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

describe("which pages need a session", () => {
  // Next anchors matchers at both ends.
  const guarded = new RegExp(`^${config.matcher.at(-1)}$`);
  it.each([
    "/",
    "/product",
    "/developers",
    "/security",
    "/about",
    "/terms",
    "/privacy",
    "/docs",
    "/docs/quick-start",
    "/sign-in",
    "/sign-up",
    "/forgot-password",
    "/reset-password",
    "/api/v1/deposits",
    "/healthz",
  ])("%s is open", (path) => expect(guarded.test(path)).toBe(false));
  it.each([
    "/dashboard",
    "/onboarding/organization",
    "/invitations/inv_1",
    "/acme/testnet/overview",
    "/about-us/testnet/overview",
    "/docs-team/testnet/overview",
    "/product-co/testnet/overview",
    "/sign-in-labs/testnet/overview",
  ])("%s is guarded", (path) => expect(guarded.test(path)).toBe(true));
});
