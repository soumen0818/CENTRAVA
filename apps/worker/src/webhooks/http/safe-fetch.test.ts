// SSRF bypass suite for webhook delivery (P6-T03, webhooks.md §6). A real HTTP server listens on
// 127.0.0.1; every bypass attempt aims at it in another spelling or through DNS, and must be
// refused before a single byte reaches it. The tests that do reach it allow 127.0.0.1 explicitly
// (a test-only policy) and prove the rest: the checked address is pinned (DNS rebinding fails),
// redirects are not followed, the deadline covers slow servers, and bodies are capped.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { DEFAULT_WEBHOOK_TARGET_POLICY, type HostResolver, type WebhookTargetPolicy } from "@centrava/core/webhooks";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { safeFetch } from "./safe-fetch.js";

const PUBLIC_V4 = "93.184.215.14";

interface Received {
  method: string | undefined;
  url: string | undefined;
  headers: IncomingMessage["headers"];
  body: Buffer;
}

let server: Server;
let port: number;
let received: Received[] = [];
let handler: (request: IncomingMessage, response: ServerResponse) => void;

beforeAll(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      received.push({
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: Buffer.concat(chunks),
      });
      handler(request, response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

afterEach(() => {
  received = [];
  handler = (_request, response) => response.writeHead(204).end();
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

/** Production rules, except plain http and the test server's port (so only the address decides). */
const productionAddresses = (): WebhookTargetPolicy => ({
  ...DEFAULT_WEBHOOK_TARGET_POLICY,
  allowHttp: true,
  allowedPorts: [port],
});

/** Test-only: 127.0.0.1 is allowed, so requests can reach the local server. */
const reachLocalServer = (): WebhookTargetPolicy => ({
  allowHttp: true,
  allowedPorts: [port],
  isAllowedAddress: (address) => address === "127.0.0.1",
});

const resolverOf =
  (answers: Record<string, string[]>): HostResolver =>
  async (hostname) => {
    const addresses = answers[hostname];
    if (addresses === undefined) throw Object.assign(new Error(`ENOTFOUND ${hostname}`), { code: "ENOTFOUND" });
    return addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  };

const request = (url: string) => ({ url, headers: { "content-type": "application/json" }, body: "{}" });

describe("bypass attempts are refused before anything is sent", () => {
  const dns = resolverOf({
    "internal.example.com": ["127.0.0.1"],
    "10.0.0.1.nip.io": ["10.0.0.1"],
    "rebind.example.com": [PUBLIC_V4, "127.0.0.1"],
    "mapped.example.com": ["::ffff:127.0.0.1"],
    "metadata.example.com": ["169.254.169.254"],
  });

  it.each([
    ["http://127.0.0.1:{port}/", "address_not_allowed"],
    ["http://2130706433:{port}/", "address_not_allowed"], // decimal
    ["http://0177.0.0.1:{port}/", "address_not_allowed"], // octal
    ["http://0x7f.0.0.1:{port}/", "address_not_allowed"], // hex
    ["http://0x7f000001:{port}/", "address_not_allowed"], // hex, one number
    ["http://127.1:{port}/", "address_not_allowed"], // short form
    ["http://[::ffff:127.0.0.1]:{port}/", "address_not_allowed"], // IPv6-mapped IPv4
    ["http://[::ffff:7f00:1]:{port}/", "address_not_allowed"],
    ["http://[::1]:{port}/", "address_not_allowed"],
    ["http://169.254.169.254:{port}/latest/meta-data/", "address_not_allowed"], // cloud metadata
    ["http://[fd00:ec2::254]:{port}/", "address_not_allowed"], // AWS IPv6 metadata
    ["http://100.100.100.200:{port}/", "address_not_allowed"], // Alibaba metadata
    ["http://internal.example.com:{port}/", "address_not_allowed"], // DNS → loopback
    ["http://10.0.0.1.nip.io:{port}/", "address_not_allowed"], // wildcard DNS → private
    ["http://rebind.example.com:{port}/", "address_not_allowed"], // public + private answers
    ["http://mapped.example.com:{port}/", "address_not_allowed"], // DNS → IPv6-mapped loopback
    ["http://metadata.example.com:{port}/", "address_not_allowed"], // DNS → metadata
    ["http://localhost:{port}/", "host_not_allowed"],
    ["http://metadata.google.internal:{port}/", "host_not_allowed"],
    ["http://user:pass@internal.example.com:{port}/", "credentials_not_allowed"],
    ["http://127.0.0.1:22/", "port_not_allowed"],
  ])("%s → %s", async (template, problem) => {
    const result = await safeFetch(request(template.replace("{port}", String(port))), {
      policy: productionAddresses(),
      resolver: dns,
    });
    expect(result).toMatchObject({ kind: "refused", problem });
    expect(received).toHaveLength(0);
  });

  it("refuses plain http under the default policy", async () => {
    const result = await safeFetch(request(`http://hooks.example.com/`), { resolver: resolverOf({}) });
    expect(result).toMatchObject({ kind: "refused", problem: "scheme_not_allowed" });
  });
});

describe("requests that are allowed", () => {
  it("sends exactly the given headers and body, with the URL's Host", async () => {
    const body = Buffer.from('{"type":"ping","note":"ünïcödé"}');
    const result = await safeFetch(
      {
        url: `http://hook.test:${port}/centrava?x=1`,
        headers: { "webhook-id": "evt_1", "content-type": "application/json" },
        body,
      },
      { policy: reachLocalServer(), resolver: resolverOf({ "hook.test": ["127.0.0.1"] }) },
    );
    expect(result).toMatchObject({ kind: "response", status: 204, address: "127.0.0.1", truncated: false });
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ method: "POST", url: "/centrava?x=1" });
    expect(received[0]?.headers).toMatchObject({
      host: `hook.test:${port}`,
      "webhook-id": "evt_1",
      "content-length": String(body.length),
    });
    expect(received[0]?.body.equals(body)).toBe(true);
  });

  it("connects to the checked address, not to a later DNS answer (rebinding)", async () => {
    // `hook.test` exists in no real DNS: success proves the socket used the pinned address.
    let calls = 0;
    const rebinding: HostResolver = async () => {
      calls += 1;
      return [{ address: calls === 1 ? "127.0.0.1" : "10.0.0.1", family: 4 }];
    };
    const result = await safeFetch(request(`http://hook.test:${port}/`), {
      policy: reachLocalServer(),
      resolver: rebinding,
    });
    expect(result).toMatchObject({ kind: "response", status: 204 });
    expect(calls).toBe(1);

    // The next attempt checks again and refuses the new answer.
    const next = await safeFetch(request(`http://hook.test:${port}/`), {
      policy: reachLocalServer(),
      resolver: rebinding,
    });
    expect(next).toMatchObject({ kind: "refused", problem: "address_not_allowed" });
    expect(received).toHaveLength(1);
  });

  it("returns a redirect as the response and does not follow it", async () => {
    handler = (_request, response) =>
      response.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" }).end();
    const result = await safeFetch(request(`http://hook.test:${port}/`), {
      policy: reachLocalServer(),
      resolver: resolverOf({ "hook.test": ["127.0.0.1"] }),
    });
    expect(result).toMatchObject({ kind: "response", status: 302 });
    expect(received).toHaveLength(1);
  });

  it("keeps only the first bytes of a large body and stops reading", async () => {
    handler = (_request, response) => {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("x".repeat(5_000_000));
    };
    const result = await safeFetch(request(`http://hook.test:${port}/`), {
      policy: reachLocalServer(),
      resolver: resolverOf({ "hook.test": ["127.0.0.1"] }),
    });
    expect(result).toMatchObject({ kind: "response", status: 200, truncated: true });
    expect(result.kind === "response" && result.body.length).toBe(2048);
  });

  it("returns a short body whole", async () => {
    handler = (_request, response) => response.writeHead(500).end("boom");
    const result = await safeFetch(request(`http://hook.test:${port}/`), {
      policy: reachLocalServer(),
      resolver: resolverOf({ "hook.test": ["127.0.0.1"] }),
    });
    expect(result).toMatchObject({ kind: "response", status: 500, body: "boom", truncated: false });
  });
});

describe("failures after the target is accepted", () => {
  const options = () => ({ policy: reachLocalServer(), resolver: resolverOf({ "hook.test": ["127.0.0.1"] }) });

  it("times out a server that never answers, within the deadline", async () => {
    handler = () => {}; // holds the request open
    const started = Date.now();
    const result = await safeFetch(request(`http://hook.test:${port}/`), { ...options(), timeoutMs: 300 });
    expect(result).toMatchObject({ kind: "failed", reason: "timeout" });
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("counts the body against the same deadline (a slow drip does not extend it)", async () => {
    handler = (_request, response) => {
      response.writeHead(200);
      const drip = setInterval(() => (response.destroyed ? clearInterval(drip) : response.write("a")), 50);
      response.on("close", () => clearInterval(drip));
    };
    const result = await safeFetch(request(`http://hook.test:${port}/`), { ...options(), timeoutMs: 400 });
    expect(result).toMatchObject({ kind: "failed", reason: "timeout" });
  });

  it("times out a DNS lookup that never answers", async () => {
    const result = await safeFetch(request(`http://hook.test:${port}/`), {
      policy: reachLocalServer(),
      resolver: () => new Promise(() => {}),
      timeoutMs: 200,
    });
    expect(result).toMatchObject({ kind: "failed", reason: "timeout" });
  });

  it("reports a refused connection", async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const closedPort = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));
    const result = await safeFetch(request(`http://hook.test:${closedPort}/`), {
      policy: { ...reachLocalServer(), allowedPorts: [closedPort] },
      resolver: resolverOf({ "hook.test": ["127.0.0.1"] }),
    });
    expect(result).toMatchObject({ kind: "failed", reason: "connection" });
  });

  it("fails on oversized response headers", async () => {
    handler = (_request, response) => response.writeHead(200, { "x-big": "a".repeat(20_000) }).end();
    const result = await safeFetch(request(`http://hook.test:${port}/`), options());
    expect(result).toMatchObject({ kind: "failed" });
  });

  it("reports TLS failures as tls", async () => {
    const result = await safeFetch(request(`https://hook.test:${port}/`), options());
    expect(result).toMatchObject({ kind: "failed", reason: "tls" });
  });

  it("does not consult the resolver for IP literals", async () => {
    const resolver = vi.fn(resolverOf({}));
    const result = await safeFetch(request(`http://127.0.0.1:${port}/`), { policy: reachLocalServer(), resolver });
    expect(result).toMatchObject({ kind: "response", status: 204 });
    expect(resolver).not.toHaveBeenCalled();
  });
});
