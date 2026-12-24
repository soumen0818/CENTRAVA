import { describe, expect, it } from "vitest";
import { proxyToApi, upstreamUrl } from "./api-proxy.js";

const API = "http://api.internal:4000";

function recorder(response: () => Response = () => new Response("{}", { status: 200 })) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return response();
  }) as unknown as typeof globalThis.fetch;
  return { calls, fetch };
}

describe("upstreamUrl", () => {
  it("maps /api/v1/... onto the API and keeps the query", () => {
    expect(upstreamUrl(API, ["v1", "deposits"], "?limit=10")).toBe(`${API}/v1/deposits?limit=10`);
    expect(upstreamUrl(API, ["v1", "auth", "sign-in", "email"], "")).toBe(`${API}/v1/auth/sign-in/email`);
  });

  it("refuses anything outside /v1 and any dot segment", () => {
    expect(upstreamUrl(API, ["healthz"], "")).toBeNull();
    expect(upstreamUrl(API, ["v1"], "")).toBeNull();
    expect(upstreamUrl(API, ["v1", "..", "admin"], "")).toBeNull();
    expect(upstreamUrl(API, ["v1", ".", "x"], "")).toBeNull();
    expect(upstreamUrl(API, ["v1", "", "x"], "")).toBeNull();
  });

  it("re-encodes segments so a decoded slash cannot add a path level", () => {
    expect(upstreamUrl(API, ["v1", "customers", "a/../b"], "")).toBe(`${API}/v1/customers/a%2F..%2Fb`);
  });
});

describe("proxyToApi", () => {
  it("forwards only allow-listed headers: cookie and origin yes, authorization and host no", async () => {
    const { calls, fetch } = recorder();
    const request = new Request("http://dash.test/api/v1/whoami", {
      headers: {
        cookie: "centrava.session_token=abc",
        origin: "http://dash.test",
        authorization: "Bearer someone-elses-key",
        "centrava-environment": "testnet",
        "centrava-organization": "org_x",
        "x-centrava-client-ip": "1.2.3.4",
        "x-unknown": "1",
      },
    });
    await proxyToApi(request, ["v1", "whoami"], { apiBase: API, fetch });
    const headers = new Headers(calls[0]?.init.headers);
    expect(calls[0]?.url).toBe(`${API}/v1/whoami`);
    expect(headers.get("cookie")).toBe("centrava.session_token=abc");
    expect(headers.get("origin")).toBe("http://dash.test");
    expect(headers.get("centrava-environment")).toBe("testnet");
    expect(headers.get("centrava-organization")).toBe("org_x");
    expect(headers.get("authorization")).toBeNull();
    expect(headers.get("x-centrava-client-ip")).toBeNull();
    expect(headers.get("x-unknown")).toBeNull();
    expect(calls[0]?.init.redirect).toBe("manual");
  });

  it("streams the request body of a POST", async () => {
    const { calls, fetch } = recorder();
    const request = new Request("http://dash.test/api/v1/customers", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "k1" },
      body: '{"external_ref":"u1"}',
    });
    await proxyToApi(request, ["v1", "customers"], { apiBase: API, fetch });
    const init = calls[0]?.init as RequestInit & { duplex?: string };
    expect(init.method).toBe("POST");
    expect(init.duplex).toBe("half");
    expect(await new Response(init.body).text()).toBe('{"external_ref":"u1"}');
    expect(new Headers(init.headers).get("idempotency-key")).toBe("k1");
  });

  it("passes every Set-Cookie through and drops hop-by-hop and encoding headers", async () => {
    const upstream = new Headers({
      "content-type": "application/json",
      "content-encoding": "gzip",
      connection: "close",
    });
    upstream.append("set-cookie", "centrava.session_token=a; HttpOnly");
    upstream.append("set-cookie", "centrava.session_data=b; HttpOnly");
    const { fetch } = recorder(() => new Response("{}", { status: 201, headers: upstream }));
    const response = await proxyToApi(new Request("http://dash.test/api/v1/auth/sign-in/email"), ["v1", "auth", "x"], {
      apiBase: API,
      fetch,
    });
    expect(response.status).toBe(201);
    expect(response.headers.getSetCookie()).toEqual([
      "centrava.session_token=a; HttpOnly",
      "centrava.session_data=b; HttpOnly",
    ]);
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("connection")).toBeNull();
    expect(response.headers.get("content-type")).toBe("application/json");
  });

  it("answers 404 for paths it does not proxy, without calling the API", async () => {
    const { calls, fetch } = recorder();
    const response = await proxyToApi(new Request("http://dash.test/api/x"), ["x"], { apiBase: API, fetch });
    expect(response.status).toBe(404);
    expect(calls).toHaveLength(0);
  });

  it("answers 502 problem+json when the API is unreachable, and 504 when it is too slow", async () => {
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof globalThis.fetch;
    const unreachable = await proxyToApi(new Request("http://dash.test/api/v1/whoami"), ["v1", "whoami"], {
      apiBase: API,
      fetch: down,
    });
    expect(unreachable.status).toBe(502);
    expect(unreachable.headers.get("content-type")).toBe("application/problem+json");
    expect(await unreachable.json()).toMatchObject({ code: "api_unavailable", status: 502 });

    const slow = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      })) as unknown as typeof globalThis.fetch;
    const timedOut = await proxyToApi(new Request("http://dash.test/api/v1/whoami"), ["v1", "whoami"], {
      apiBase: API,
      fetch: slow,
      timeoutMs: 10,
    });
    expect(timedOut.status).toBe(504);
  });
});
