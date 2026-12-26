import { Writable } from "node:stream";
import { defineRoute } from "@centrava/schemas";
import { Controller } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createTestApp } from "../test-support/app.js";
import { testApiEnv } from "../test-support/env.js";
import { Route } from "./route.js";

const crash = defineRoute({
  operationId: "crashForLogs",
  method: "get",
  path: "/v1/test-crash",
  tag: "Health",
  summary: "Throws on purpose",
  access: { public: "test route" },
  response: { status: 200, description: "Never.", schema: z.object({}) },
});

@Controller()
class CrashController {
  @Route(crash)
  crash(): never {
    throw new Error("simulated failure: relation users_secret does not exist");
  }
}

interface LogLine {
  level: string;
  msg: string;
  requestId?: string;
  traceId?: string;
  err?: { message: string; stack: string };
}

describe("error logging", () => {
  const lines: LogLine[] = [];
  let app: NestExpressApplication;

  beforeAll(async () => {
    const sink = new Writable({
      write(chunk, _encoding, done) {
        for (const line of String(chunk).trim().split("\n")) lines.push(JSON.parse(line) as LogLine);
        done();
      },
    });
    app = await createTestApp({
      env: testApiEnv({ LOG_LEVEL: "info" }),
      controllers: [CrashController],
      logDestination: sink,
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it("logs an internal error with its stack under the same request ID the client sees", async () => {
    const res = await request(app.getHttpServer()).get("/v1/test-crash");
    expect(res.status).toBe(500);
    expect(res.text).not.toContain("users_secret");
    const line = lines.find((entry) => entry.requestId === res.body.request_id && entry.level === "error");
    expect(line?.err?.message).toContain("users_secret");
    expect(line?.err?.stack).toContain("CrashController");
  });

  it("logs the caller's trace ID, also for an error, and sends it back", async () => {
    const traceId = "4bf92f3577b34da6a3ce929d0e0e4736";
    const res = await request(app.getHttpServer())
      .get("/v1/test-crash")
      .set("traceparent", `00-${traceId}-00f067aa0ba902b7-01`);
    expect(res.headers["traceparent"]).toContain(traceId);
    const written = lines.filter((entry) => entry.requestId === res.body.request_id);
    expect(written.length).toBeGreaterThan(0);
    for (const line of written) expect(line.traceId).toBe(traceId);
  });

  it("logs client errors as warnings without an error object", async () => {
    const res = await request(app.getHttpServer()).get("/v1/does-not-exist");
    expect(res.status).toBe(404);
    const line = lines.find((entry) => entry.requestId === res.body.request_id);
    expect(line?.level).toBe("warn");
    expect(line?.err).toBeUndefined();
  });
});
