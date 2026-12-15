import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../app.module.js";
import { configureApp } from "../bootstrap.js";
import { testApiEnv } from "../test-support/env.js";

describe("health endpoints", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(testApiEnv())] }).compile();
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

  it("probes are not under /v1", async () => {
    const res = await request(app.getHttpServer()).get("/v1/healthz");
    expect(res.status).toBe(404);
  });
});
