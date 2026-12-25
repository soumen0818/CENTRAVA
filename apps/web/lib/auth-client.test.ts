import { afterEach, describe, expect, it, vi } from "vitest";
import { authErrorMessage, authPost, verifiedCallbackUrl, withNext } from "./auth-client.js";

afterEach(() => vi.unstubAllGlobals());

describe("auth client", () => {
  it("reports a network failure as a result, not an exception", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });
    const result = await authPost("/sign-in/email", {});
    expect(result).toEqual({ ok: false, status: 0, body: {} });
    expect(authErrorMessage(result)).toMatch(/could not be reached/);
  });

  it("accepts an answer without a JSON body", async () => {
    vi.stubGlobal("fetch", async () => new Response("Bad gateway", { status: 502 }));
    expect(await authPost("/sign-in/email", {})).toEqual({ ok: false, status: 502, body: {} });
  });

  it.each([
    [429, {}, /Too many attempts/],
    [401, { code: "INVALID_EMAIL_OR_PASSWORD" }, /email or password is not right/],
    [403, { code: "EMAIL_NOT_VERIFIED" }, /Verify your email/],
    [400, { code: "PASSWORD_COMPROMISED", message: "Found in a data breach." }, /^Found in a data breach\.$/],
    [400, {}, /Something went wrong/],
  ])("explains %i %j", (status, body, expected) => {
    expect(authErrorMessage({ ok: false, status, body })).toMatch(expected);
  });

  it("carries the page to return to through sign-up and the verification email", () => {
    expect(withNext("/sign-up", "/dashboard")).toBe("/sign-up");
    expect(withNext("/sign-up", "/invitations/inv_1?a=b")).toBe("/sign-up?next=%2Finvitations%2Finv_1%3Fa%3Db");
    expect(verifiedCallbackUrl("https://app.example.test", "/invitations/inv_1")).toBe(
      "https://app.example.test/sign-in?verified=1&next=%2Finvitations%2Finv_1",
    );
  });
});
