import type { Registry } from "@centrava/observability";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createTestApp } from "../test-support/app.js";
import { METRICS_REGISTRY } from "./tokens.js";

let app: NestExpressApplication;

beforeAll(async () => {
  app = await createTestApp();
});
afterAll(async () => {
  await app.close();
});

it("counts requests by route template and outcome, never by address, refused ones too", async () => {
  const server = app.getHttpServer();
  await request(server).get("/healthz");
  await request(server).get("/v1/deposits/dep_1").set("Authorization", "Bearer nonsense");
  await request(server).get("/v1/deposits/dep_2?customer=secret").set("Authorization", "Bearer nonsense");
  await request(server).get("/nobody/knows/this");

  const text = await app.get<Registry>(METRICS_REGISTRY).metrics();
  const count = (labels: string) =>
    text.match(new RegExp(`centrava_http_request_duration_seconds_count\\{service="api",${labels}\\} (\\d+)`))?.[1];
  expect(count('method="GET",route="/healthz",status="200"')).toBe("1");
  expect(count('method="GET",route="/v1/deposits/:id",status="401"')).toBe("2");
  expect(count('method="GET",route="unmatched",status="404"')).toBe("1");
  expect(text).not.toMatch(/dep_1|secret|nobody/);
  // The pools report before the first query as well.
  expect(text).toContain('centrava_db_pool_max_connections{pool="app",service="api"} 10');
  expect(text).toContain('centrava_db_pool_busy_connections{pool="auth",service="api"} 0');
});
