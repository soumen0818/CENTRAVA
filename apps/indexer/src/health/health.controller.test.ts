import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../app.module.js";
import { configureApp } from "../bootstrap.js";
import type { Readiness } from "../metrics/indexer-monitor.js";
import { testIndexerEnv } from "../test-support/env.js";
import { HealthController } from "./health.controller.js";
import { READINESS, type ReadinessSource } from "./readiness.js";

describe("health endpoints", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(testIndexerEnv())] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("GET /healthz returns 200 ok", async () => {
    const res = await request(app.getHttpServer()).get("/healthz");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
  });

  it("GET /readyz returns 200 ready", async () => {
    const res = await request(app.getHttpServer()).get("/readyz");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ready", checks: {} });
  });

  it("echoes a valid request ID and does not advertise the framework", async () => {
    const res = await request(app.getHttpServer()).get("/healthz").set("x-request-id", "test-request-0001");
    expect(res.headers["x-request-id"]).toBe("test-request-0001");
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });
});

describe("GET /readyz with a readiness source", () => {
  let app: INestApplication;
  let readiness: Readiness;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [{ provide: READINESS, useValue: { readiness: () => readiness } satisfies ReadinessSource }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("returns 200 with the role and lag when ready", async () => {
    readiness = {
      ready: true,
      checks: { database: "ok", rpc: "ok", sample: "ok", lag: "ok" },
      role: { streams: [0], processor: true },
      lagLedgers: { "0": 2 },
    };
    const res = await request(app.getHttpServer()).get("/readyz");
    expect(res.status).toBe(200);
    const { ready: _ready, ...rest } = readiness;
    expect(res.body).toEqual({ status: "ready", ...rest });
  });

  it("returns 503 with the failing checks when not ready", async () => {
    readiness = {
      ready: false,
      checks: { database: "unreachable", rpc: "ok", sample: "ok", lag: "ok" },
      role: { streams: [], processor: false },
      lagLedgers: {},
    };
    const res = await request(app.getHttpServer()).get("/readyz");
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ status: "not_ready", checks: { database: "unreachable" } });
    // Liveness does not depend on readiness: a slow database must not get the process restarted.
    expect((await request(app.getHttpServer()).get("/healthz")).status).toBe(200);
  });
});
