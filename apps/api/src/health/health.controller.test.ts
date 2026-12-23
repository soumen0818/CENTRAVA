import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp } from "../test-support/app.js";

describe("health endpoints", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it("GET /healthz returns 200 ok", async () => {
    const res = await request(app.getHttpServer()).get("/healthz");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
  });

  it("GET /readyz returns 503 service_unavailable while the database is unreachable", async () => {
    // The test environment points at a closed port (127.0.0.1:1); the database case is covered by
    // the integration test (test/integration/auth-flow.test.ts).
    const res = await request(app.getHttpServer()).get("/readyz");
    expect(res.status).toBe(503);
    expect(res.headers["content-type"]).toMatch(/^application\/problem\+json/);
    expect(res.body).toMatchObject({
      code: "service_unavailable",
      detail: "A dependency of this process is not available.",
    });
  });

  it("sends our request ID, echoes a valid client ID, and does not advertise the framework", async () => {
    const res = await request(app.getHttpServer()).get("/healthz").set("x-request-id", "test-request-0001");
    expect(res.headers["centrava-request-id"]).toMatch(/^req_[0-9a-z]{26}$/);
    expect(res.headers["x-request-id"]).toBe("test-request-0001");
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });

  it("probes are not under /v1", async () => {
    const res = await request(app.getHttpServer()).get("/v1/healthz");
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("route_not_found");
  });
});
