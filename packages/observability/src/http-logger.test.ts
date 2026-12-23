import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Writable } from "node:stream";
import { pinoHttp } from "pino-http";
import { afterEach, describe, expect, it } from "vitest";
import { httpLoggerOptions } from "./http-logger.js";

interface LogLine {
  level: string;
  msg: string;
  requestId?: string;
  clientRequestId?: string;
  req?: { headers: Record<string, string | undefined> };
}

const servers: ReturnType<typeof createServer>[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

/** Serves one request through pino-http and returns the parsed log lines. */
async function logRequest(path: string, headers: Record<string, string> = {}): Promise<LogLine[]> {
  const lines: string[] = [];
  const sink = new Writable({
    write(chunk, _encoding, done) {
      lines.push(String(chunk));
      done();
    },
  });
  const httpLogger = pinoHttp(httpLoggerOptions({ service: "test", level: "info" }), sink);
  const server = createServer((req, res) => {
    httpLogger(req, res);
    req.log.info("inside handler");
    res.statusCode = path === "/missing" ? 404 : 200;
    res.end("ok");
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await fetch(`http://127.0.0.1:${port}${path}`, { headers });
  await new Promise((resolve) => setImmediate(resolve));
  return lines.flatMap((chunk) => chunk.trim().split("\n")).map((line) => JSON.parse(line) as LogLine);
}

describe("httpLoggerOptions", () => {
  it("adds our request ID and the client's ID to every log line of the request", async () => {
    const logs = await logRequest("/v1/things", { "x-request-id": "client-abcdef-123" });
    expect(logs.length).toBe(2);
    const ids = new Set(logs.map((line) => line.requestId));
    expect(ids.size).toBe(1);
    expect([...ids][0]).toMatch(/^req_[0-9a-z]{26}$/);
    for (const line of logs) expect(line.clientRequestId).toBe("client-abcdef-123");
  });

  it("omits clientRequestId when the client sent none or a malformed one", async () => {
    const logs = await logRequest("/v1/things", { "x-request-id": "bad id" });
    for (const line of logs) expect(line).not.toHaveProperty("clientRequestId");
  });

  it("redacts credentials in request headers", async () => {
    const logs = await logRequest("/v1/things", { authorization: "Bearer secret-token-value" });
    const completed = logs.find((line) => line.msg === "request completed");
    expect(completed?.req?.headers["authorization"]).toBe("[REDACTED]");
    expect(JSON.stringify(logs)).not.toContain("secret-token-value");
  });

  it("logs client errors as warnings and skips probe paths", async () => {
    const missing = await logRequest("/missing");
    expect(missing.find((line) => line.msg === "request completed")?.level).toBe("warn");
    const probe = await logRequest("/healthz");
    expect(probe.some((line) => line.msg === "request completed")).toBe(false);
  });
});
