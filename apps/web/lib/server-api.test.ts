import { afterEach, expect, it, vi } from "vitest";
import { getInvitation } from "./server-api";

const request = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ getAll: () => [{ name: "centrava.session_token", value: "s" }] }),
  headers: async () => request.headers,
}));

afterEach(() => vi.unstubAllGlobals());

it("passes on the visitor's address, so that limits count per visitor and not for the whole dashboard", async () => {
  const fetched = vi.fn(async (_url: string, _init: RequestInit) => Response.json({}));
  vi.stubGlobal("fetch", fetched);

  request.headers = new Headers({ "x-forwarded-for": "203.0.113.7", authorization: "Bearer x" });
  await getInvitation("inv_1");
  expect(fetched.mock.calls[0]?.[1].headers).toEqual({
    accept: "application/json",
    cookie: "centrava.session_token=s",
    "x-forwarded-for": "203.0.113.7",
  });

  request.headers = new Headers();
  await getInvitation("inv_1");
  expect(fetched.mock.calls[1]?.[1].headers).not.toHaveProperty("x-forwarded-for");
});
