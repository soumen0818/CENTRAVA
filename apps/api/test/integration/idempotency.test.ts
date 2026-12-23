// Idempotency-Key against a real PostgreSQL (P5-T05, api-guidelines.md §8): replay, reuse with a
// different request, a concurrent duplicate, failures that leave nothing behind, required keys,
// tenant scope, and endpoints that refuse the header.
import { newUuid } from "@centrava/core";
import { type AppDatabase, insertAuditLog, runMigrations } from "@centrava/db";
import { closePool, startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import { defineRoute } from "@centrava/schemas";
import { Body, Controller, Inject } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { CurrentPrincipal, type Principal } from "../../src/auth/principal.js";
import { APP_DATABASE } from "../../src/database/database.module.js";
import { ApiError } from "../../src/http/api-error.js";
import { Route } from "../../src/http/route.js";
import { createTestApp } from "../../src/test-support/app.js";
import { testApiEnv } from "../../src/test-support/env.js";
import { APP_URL, Dashboard, Outbox, type TestUser } from "./support/dashboard.js";

const thing = z.object({ marker: z.string(), run: z.number() });
const body = z.strictObject({ marker: z.string(), extra: z.record(z.string(), z.unknown()).optional() });
const fixture = (operationId: string, path: `/${string}`, extra: object = {}) =>
  defineRoute({
    operationId,
    method: "post",
    path,
    tag: "Health",
    summary: operationId,
    access: { permission: "customers:write" },
    request: { body },
    response: { status: 201, description: "Created.", schema: thing },
    ...extra,
  });

const createThing = fixture("createThing", "/v1/test-things");
const requiredThing = fixture("requiredThing", "/v1/test-required", { idempotency: "required" });
const slowThing = fixture("slowThing", "/v1/test-slow");
const failingThing = fixture("failingThing", "/v1/test-failing", { errors: ["conflict"] });
const emptyThing = defineRoute({
  operationId: "emptyThing",
  method: "post",
  path: "/v1/test-empty",
  tag: "Health",
  summary: "No content",
  access: { permission: "customers:write" },
  request: { body },
  response: { status: 204, description: "Done." },
});

/** How many times each marker's handler ran. */
const runs = new Map<string, number>();
/** The slow handler waits for this. */
let gate: { entered: () => void; release: Promise<void> } = { entered: () => undefined, release: Promise.resolve() };

@Controller()
class ThingsController {
  constructor(@Inject(APP_DATABASE) private readonly database: AppDatabase) {}

  /** A change in the database, like a real handler's: one audit row per run. */
  private async record(principal: Principal, marker: string) {
    const run = (runs.get(marker) ?? 0) + 1;
    runs.set(marker, run);
    await this.database.tenantTx(principal, (tx) =>
      insertAuditLog(tx, {
        id: newUuid(),
        orgId: principal.orgId,
        environment: principal.environment,
        actorType: "user",
        actorId: principal.actor.type === "user" ? principal.actor.userId : principal.actor.apiKeyId,
        actorLabel: "test",
        action: "test.thing_created",
        targetType: "thing",
        targetId: newUuid(),
        requestId: null,
        ip: null,
        userAgent: null,
        metadata: { marker },
      }),
    );
    return { marker, run };
  }

  @Route(createThing)
  create(@CurrentPrincipal() principal: Principal, @Body() input: { marker: string }) {
    return this.record(principal, input.marker);
  }

  @Route(requiredThing)
  required(@CurrentPrincipal() principal: Principal, @Body() input: { marker: string }) {
    return this.record(principal, input.marker);
  }

  @Route(slowThing)
  async slow(@CurrentPrincipal() principal: Principal, @Body() input: { marker: string }) {
    const result = await this.record(principal, input.marker);
    gate.entered();
    await gate.release;
    return result;
  }

  @Route(failingThing)
  async failing(@CurrentPrincipal() principal: Principal, @Body() input: { marker: string }) {
    await this.record(principal, input.marker);
    throw new ApiError("conflict", "The thing conflicts.");
  }

  @Route(emptyThing)
  async empty(@CurrentPrincipal() principal: Principal, @Body() input: { marker: string }) {
    await this.record(principal, input.marker);
  }
}

let database: TestDatabase;
let admin: pg.Pool;
let app: NestExpressApplication;
let dashboard: Dashboard;
let owner: TestUser;
let viewer: TestUser;
let stranger: TestUser;

const api = () => request(app.getHttpServer());
const key = () => `"${newUuid()}"`;

function post(path: string, idempotencyKey: string | undefined, payload: object | string, user = owner) {
  const call = api().post(path).set(Dashboard.headers(user));
  if (idempotencyKey !== undefined) call.set("Idempotency-Key", idempotencyKey);
  if (typeof payload === "string") call.set("Content-Type", "application/json");
  return call.send(payload);
}

async function auditRows(marker: string): Promise<number> {
  const { rows } = await admin.query<{ n: number }>(
    "select count(*)::int as n from audit_logs where action = 'test.thing_created' and metadata->>'marker' = $1",
    [marker],
  );
  return rows[0]?.n ?? 0;
}

async function keyRows(): Promise<number> {
  const { rows } = await admin.query<{ n: number }>("select count(*)::int as n from idempotency_keys");
  return rows[0]?.n ?? 0;
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  admin = new pg.Pool({ connectionString: database.urls.superuser, max: 2 });
  const outbox = new Outbox();
  app = await createTestApp({
    env: testApiEnv({ DATABASE_URL_APP: database.urls.app, DATABASE_URL_AUTH: database.urls.auth, APP_URL }),
    emailSender: outbox,
    controllers: [ThingsController],
  });
  dashboard = new Dashboard(app, outbox, admin);
  owner = await dashboard.newUser();
  viewer = await dashboard.newUser();
  stranger = await dashboard.newUser();
  const orgId = await dashboard.newOrganization(owner);
  await dashboard.join(viewer, orgId, "viewer");
  await dashboard.newOrganization(stranger);
});

afterAll(async () => {
  await app?.close();
  await closePool(admin);
  await database?.stop();
});

describe("replay", () => {
  it("runs the request once and returns the stored response to a retry, marked as replayed", async () => {
    const k = key();
    const first = await post("/v1/test-things", k, { marker: "replay" });
    expect(first.status).toBe(201);
    expect(first.body).toEqual({ marker: "replay", run: 1 });
    expect(first.headers["idempotent-replayed"]).toBeUndefined();

    const retry = await post("/v1/test-things", k, { marker: "replay" });
    expect(retry.status).toBe(201);
    expect(retry.body).toEqual(first.body);
    expect(retry.headers["idempotent-replayed"]).toBe("true");
    expect(await auditRows("replay")).toBe(1);
  });

  it("treats the same JSON with other key order and spacing as the same request; accepts the bare key form", async () => {
    const k = newUuid();
    const first = await post("/v1/test-things", k, '{"marker":"order","extra":{"a":1,"b":2}}');
    const retry = await post("/v1/test-things", `"${k}"`, '{ "extra": { "b": 2, "a": 1 }, "marker": "order" }');
    expect(first.status).toBe(201);
    expect(retry.headers["idempotent-replayed"]).toBe("true");
    expect(await auditRows("order")).toBe(1);
  });

  it("stores a 204 too", async () => {
    const k = key();
    expect((await post("/v1/test-empty", k, { marker: "empty" })).status).toBe(204);
    const retry = await post("/v1/test-empty", k, { marker: "empty" });
    expect(retry.status).toBe(204);
    expect(retry.text).toBe("");
    expect(retry.headers["idempotent-replayed"]).toBe("true");
    expect(await auditRows("empty")).toBe(1);
  });

  it("checks access again: a member without the permission gets no stored response", async () => {
    const k = key();
    expect((await post("/v1/test-things", k, { marker: "access" })).status).toBe(201);
    const denied = await post("/v1/test-things", k, { marker: "access" }, viewer);
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe("permission_denied");
  });

  it("runs every time without a key", async () => {
    await post("/v1/test-things", undefined, { marker: "no-key" });
    await post("/v1/test-things", undefined, { marker: "no-key" });
    expect(await auditRows("no-key")).toBe(2);
  });
});

describe("reuse with a different request", () => {
  it("refuses another body or another path with 422 idempotency_key_reused", async () => {
    const k = key();
    expect((await post("/v1/test-things", k, { marker: "reuse" })).status).toBe(201);
    const otherBody = await post("/v1/test-things", k, { marker: "reuse-2" });
    expect(otherBody.status).toBe(422);
    expect(otherBody.body.code).toBe("idempotency_key_reused");
    const otherPath = await post("/v1/test-required", k, { marker: "reuse" });
    expect(otherPath.status).toBe(422);
    expect(await auditRows("reuse")).toBe(1);
    expect(await auditRows("reuse-2")).toBe(0);
  });

  it("keeps keys per organization: another organization's identical key is a new request", async () => {
    const k = key();
    expect((await post("/v1/test-things", k, { marker: "scope" })).body.run).toBe(1);
    const other = await post("/v1/test-things", k, { marker: "scope" }, stranger);
    expect(other.status).toBe(201);
    expect(other.body.run).toBe(2);
    expect(other.headers["idempotent-replayed"]).toBeUndefined();
  });
});

describe("concurrent duplicate", () => {
  it("refuses a duplicate while the first request runs, then replays its response", async () => {
    let release: () => void = () => undefined;
    const entered = new Promise<void>((resolve) => {
      gate = {
        entered: resolve,
        release: new Promise<void>((done) => {
          release = done;
        }),
      };
    });
    const k = key();
    const first = post("/v1/test-slow", k, { marker: "slow" }).then((response) => response);
    await entered;

    const duplicate = await post("/v1/test-slow", k, { marker: "slow" });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.code).toBe("idempotency_request_in_progress");

    release();
    expect((await first).status).toBe(201);
    const retry = await post("/v1/test-slow", k, { marker: "slow" });
    expect(retry.status).toBe(201);
    expect(retry.headers["idempotent-replayed"]).toBe("true");
    expect(await auditRows("slow")).toBe(1);
  });
});

describe("failures", () => {
  it("leave no changes and no key: a retry with the same key runs again", async () => {
    const before = await keyRows();
    const k = key();
    const failed = await post("/v1/test-failing", k, { marker: "failing" });
    expect(failed.status).toBe(409);
    expect(failed.body.code).toBe("conflict");
    // The handler's own write was rolled back with the key.
    expect(await auditRows("failing")).toBe(0);
    expect(await keyRows()).toBe(before);

    const again = await post("/v1/test-failing", k, { marker: "failing" });
    expect(again.status).toBe(409);
    expect(again.headers["idempotent-replayed"]).toBeUndefined();
    expect(runs.get("failing")).toBe(2);
  });

  it("do not store validation errors either", async () => {
    const before = await keyRows();
    const invalid = await post("/v1/test-things", key(), { marker: 1 });
    expect(invalid.status).toBe(400);
    expect(await keyRows()).toBe(before);
  });
});

describe("the header", () => {
  it("is required where the contract says so", async () => {
    const missing = await post("/v1/test-required", undefined, { marker: "required" });
    expect(missing.status).toBe(400);
    expect(missing.body.code).toBe("idempotency_key_missing");
    expect((await post("/v1/test-required", key(), { marker: "required" })).status).toBe(201);
  });

  it("must be a valid key", async () => {
    for (const bad of ['""', '"unterminated', `"${"k".repeat(256)}"`, "two words"]) {
      const response = await post("/v1/test-things", bad, { marker: "bad" });
      expect(response.status, bad).toBe(400);
      expect(response.body.code).toBe("invalid_request");
    }
    expect(await auditRows("bad")).toBe(0);
  });

  it("is refused where a stored response would keep a secret (creating an API key)", async () => {
    const response = await api()
      .post("/v1/api-keys")
      .set(Dashboard.headers(owner))
      .set("Idempotency-Key", key())
      .send({ name: "x", permissions: ["org:read"] });
    expect(response.status).toBe(400);
    expect(response.body.code).toBe("invalid_request");
    expect(response.body.detail).toMatch(/does not accept an Idempotency-Key/);
  });

  it("is ignored on reads", async () => {
    const response = await api().get("/v1/whoami").set(Dashboard.headers(owner)).set("Idempotency-Key", key());
    expect(response.status).toBe(200);
  });
});
