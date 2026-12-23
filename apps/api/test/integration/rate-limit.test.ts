// Rate limits against a real PostgreSQL (P5-T06, api-guidelines.md §9): token buckets per API key,
// per signed-in member, per client address on public routes and for failed authentication, with
// the IETF RateLimit header fields and `429 rate_limited` + `Retry-After`.
//
// Users, the organization and keys are made through a normal app; the limits are tested on a
// second app on the same database, with tiny budgets (3 at once, 1 per second).
import { runMigrations } from "@centrava/db";
import { closePool, startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import type { NestExpressApplication } from "@nestjs/platform-express";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateApiKey } from "../../src/auth/api-keys/api-key-format.js";
import { createTestApp } from "../../src/test-support/app.js";
import { testApiEnv } from "../../src/test-support/env.js";
import { APP_URL, Dashboard, Outbox, type TestUser } from "./support/dashboard.js";

let database: TestDatabase;
let admin: pg.Pool;
let setupApp: NestExpressApplication;
let limited: NestExpressApplication;
let behindProxy: NestExpressApplication;
let owner: TestUser;
let developer: TestUser;
const keys: string[] = [];

const TINY = {
  RATE_LIMIT_BURST: "3",
  RATE_LIMIT_PER_SECOND: "1",
  RATE_LIMIT_IP_BURST: "3",
  RATE_LIMIT_IP_PER_SECOND: "1",
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const bearer = (key: string) => ({ Authorization: `Bearer ${key}` });

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  admin = new pg.Pool({ connectionString: database.urls.superuser, max: 2 });
  const urls = { DATABASE_URL_APP: database.urls.app, DATABASE_URL_AUTH: database.urls.auth, APP_URL };
  const outbox = new Outbox();
  setupApp = await createTestApp({ env: testApiEnv(urls), emailSender: outbox });
  const dashboard = new Dashboard(setupApp, outbox, admin);
  owner = await dashboard.newUser();
  developer = await dashboard.newUser();
  const orgId = await dashboard.newOrganization(owner);
  await dashboard.join(developer, orgId, "developer");
  for (const name of ["a", "b"]) {
    const created = await request(setupApp.getHttpServer())
      .post("/v1/api-keys")
      .set(Dashboard.headers(owner))
      .send({ name, permissions: ["org:read"] });
    expect(created.status).toBe(201);
    keys.push(created.body.secret as string);
  }
  limited = await createTestApp({ env: testApiEnv({ ...urls, ...TINY }) });
  behindProxy = await createTestApp({ env: testApiEnv({ ...urls, ...TINY, TRUST_PROXY: "loopback" }) });
});

afterAll(async () => {
  await setupApp?.close();
  await limited?.close();
  await behindProxy?.close();
  await closePool(admin);
  await database?.stop();
});

describe("per API key", () => {
  it("allows the burst, then answers 429 with Retry-After; other keys are not affected", async () => {
    const api = () => request(limited.getHttpServer());
    const first = await api()
      .get("/v1/whoami")
      .set(bearer(keys[0] as string));
    expect(first.status).toBe(200);
    expect(first.headers["ratelimit-policy"]).toBe('"api_key";q=3;w=3');
    expect(first.headers["ratelimit"]).toBe('"api_key";a=2;w=1');
    expect(
      (
        await api()
          .get("/v1/whoami")
          .set(bearer(keys[0] as string))
      ).status,
    ).toBe(200);
    expect(
      (
        await api()
          .get("/v1/whoami")
          .set(bearer(keys[0] as string))
      ).status,
    ).toBe(200);

    const refused = await api()
      .get("/v1/whoami")
      .set(bearer(keys[0] as string));
    expect(refused.status).toBe(429);
    expect(refused.headers["content-type"]).toMatch(/application\/problem\+json/);
    expect(refused.body.code).toBe("rate_limited");
    expect(refused.headers["retry-after"]).toBe("1");
    expect(refused.headers["ratelimit"]).toBe('"api_key";a=0;w=3');

    expect(
      (
        await api()
          .get("/v1/whoami")
          .set(bearer(keys[1] as string))
      ).status,
    ).toBe(200);

    await sleep(1100);
    expect(
      (
        await api()
          .get("/v1/whoami")
          .set(bearer(keys[0] as string))
      ).status,
    ).toBe(200);
  });
});

describe("per signed-in member", () => {
  it("has its own bucket per member", async () => {
    const api = () => request(limited.getHttpServer());
    for (let i = 0; i < 3; i += 1) {
      const response = await api().get("/v1/whoami").set(Dashboard.headers(owner));
      expect(response.status).toBe(200);
      expect(response.headers["ratelimit-policy"]).toBe('"member";q=3;w=3');
    }
    expect((await api().get("/v1/whoami").set(Dashboard.headers(owner))).status).toBe(429);
    expect((await api().get("/v1/whoami").set(Dashboard.headers(developer))).status).toBe(200);
  });
});

describe("per client address", () => {
  it("limits public routes, but never the health probes", async () => {
    const api = () => request(limited.getHttpServer());
    for (let i = 0; i < 10; i += 1) {
      const health = await api().get("/healthz");
      expect(health.status).toBe(200);
      expect(health.headers["ratelimit-policy"]).toBeUndefined();
    }
    for (let i = 0; i < 3; i += 1) expect((await api().get("/v1/openapi.json")).status).toBe(200);
    const refused = await api().get("/v1/openapi.json");
    expect(refused.status).toBe(429);
    expect(refused.headers["ratelimit-policy"]).toBe('"ip";q=3;w=3');
  });

  it("refuses an address that keeps failing to authenticate, before looking at its credentials", async () => {
    // Fresh address: this app trusts the loopback proxy, so X-Forwarded-For decides the address.
    const from = (ip: string) => request(behindProxy.getHttpServer()).get("/v1/whoami").set("X-Forwarded-For", ip);
    const wrong = generateApiKey("testnet").key;
    for (let i = 0; i < 3; i += 1) {
      const failed = await from("203.0.113.7").set(bearer(wrong));
      expect(failed.status).toBe(401);
      expect(failed.headers["ratelimit-policy"]).toBe('"auth_failure";q=3;w=3');
    }
    const blocked = await from("203.0.113.7").set(bearer(wrong));
    expect(blocked.status).toBe(429);
    // Even a valid key from that address waits until the failures drain.
    expect((await from("203.0.113.7").set(bearer(keys[1] as string))).status).toBe(429);
    // Other addresses are unaffected.
    expect((await from("198.51.100.20").set(bearer(keys[1] as string))).status).toBe(200);
  });

  it("ignores X-Forwarded-For unless TRUST_PROXY allows the proxy (clients cannot pick their address)", async () => {
    const api = () => request(limited.getHttpServer());
    // The earlier test emptied this app's bucket for the test client's real address.
    const spoofed = await api().get("/v1/openapi.json").set("X-Forwarded-For", "192.0.2.99");
    expect(spoofed.status).toBe(429);
    const viaProxy = await request(behindProxy.getHttpServer())
      .get("/v1/openapi.json")
      .set("X-Forwarded-For", "192.0.2.99");
    expect(viaProxy.status).toBe(200);
  });
});
