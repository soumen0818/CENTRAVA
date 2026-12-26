import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { Writable } from "node:stream";
import { pinoHttp } from "pino-http";
import { afterEach, describe, expect, it } from "vitest";
import { httpLoggerOptions } from "./http-logger.js";
import { requestTracing } from "./request-tracing.js";
import { startTracing } from "./tracing.js";

const TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736";
const PARENT_SPAN = "00f067aa0ba902b7";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function listen(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  cleanups.push(() => new Promise((done) => server.close(done)));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** One request to a server set up like the API: its log lines and its response headers. */
async function request(path: string, headers: Record<string, string> = {}, status = 200) {
  const lines: string[] = [];
  const sink = new Writable({
    write(chunk, _encoding, done) {
      lines.push(...String(chunk).trim().split("\n"));
      done();
    },
  });
  const log = pinoHttp(httpLoggerOptions({ service: "test", level: "info" }), sink);
  const traced = requestTracing({ route: () => "/v1/things/:id" });
  const url = await listen((req, res) =>
    traced(req, res, () => {
      log(req, res);
      req.log.info("inside handler");
      res.statusCode = status;
      res.end("ok");
    }),
  );
  const response = await fetch(`${url}${path}`, { headers });
  await response.text();
  await new Promise((done) => setImmediate(done));
  return {
    traceparent: response.headers.get("traceparent"),
    logs: lines.map((line) => JSON.parse(line) as { traceId?: string }),
  };
}

interface ExportedSpan {
  traceId: string;
  parentSpanId?: string;
  name: string;
  status: { code?: number };
  attributes: { key: string; value: Record<string, unknown> }[];
}

describe("without an OTLP endpoint", () => {
  it("puts the caller's trace ID on every log line and in the response", async () => {
    const { logs, traceparent } = await request("/v1/things/1", { traceparent: `00-${TRACE_ID}-${PARENT_SPAN}-01` });
    expect(logs.map((line) => line.traceId)).toEqual([TRACE_ID, TRACE_ID]);
    expect(traceparent).toMatch(new RegExp(`^00-${TRACE_ID}-[0-9a-f]{16}-0[01]$`));
  });

  it.each([
    ["none", undefined],
    ["a malformed one", 'x"}\\n{"level":"error'],
    ["all zeros", `00-${"0".repeat(32)}-${PARENT_SPAN}-01`],
  ])("makes a new trace ID when the caller sent %s", async (_name, value) => {
    const headers: Record<string, string> = value === undefined ? {} : { traceparent: value };
    const first = await request("/v1/things/1", headers);
    const second = await request("/v1/things/1", headers);
    const ids = new Set(first.logs.map((line) => line.traceId));
    expect(ids.size).toBe(1);
    expect([...ids][0]).toMatch(/^(?!0{32})[0-9a-f]{32}$/);
    expect(first.traceparent).toContain([...ids][0]);
    expect(second.logs[0]?.traceId).not.toBe(first.logs[0]?.traceId);
  });

  it("leaves health checks alone", async () => {
    const { traceparent } = await request("/healthz");
    expect(traceparent).toBeNull();
  });
});

describe("with an OTLP endpoint", () => {
  it("exports one span per request: the caller's trace, the route's template, and nothing of the address", async () => {
    const bodies: string[] = [];
    const collector = await listen((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        if (req.url === "/v1/traces") bodies.push(body);
        res.setHeader("content-type", "application/json");
        res.end("{}");
      });
    });
    const tracing = await startTracing({ serviceName: "api", otlpEndpoint: collector });
    const { logs } = await request(
      "/v1/things/1?token=one-time-secret",
      { traceparent: `00-${TRACE_ID}-${PARENT_SPAN}-01` },
      503,
    );
    await request("/readyz");
    await tracing.shutdown(); // sends what is waiting

    expect(logs[0]?.traceId).toBe(TRACE_ID);
    const spans = bodies
      .map((body) => JSON.parse(body) as { resourceSpans: { scopeSpans: { spans: ExportedSpan[] }[] }[] })
      .flatMap((body) => body.resourceSpans.flatMap((resource) => resource.scopeSpans.flatMap((scope) => scope.spans)));
    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({
      traceId: TRACE_ID,
      parentSpanId: PARENT_SPAN,
      name: "GET /v1/things/:id",
      status: { code: 2 },
    });
    expect(spans[0]?.attributes).toContainEqual({ key: "http.response.status_code", value: { intValue: 503 } });
    expect(bodies.join("")).not.toContain("one-time-secret");
  });
});
