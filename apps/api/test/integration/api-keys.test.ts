// API key management against a real PostgreSQL (P5-T04): the secret is shown once, a revoked key
// fails on the next request, a test key cannot reach mainnet, no permission escalation through
// keys, audit entries, pagination and `last_used_at`.
import { newUuid, toPublicId, type Uuid } from "@centrava/core";
import { runMigrations } from "@centrava/db";
import { closePool, startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import type { NestExpressApplication } from "@nestjs/platform-express";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateApiKey, hashApiKey, parseApiKey } from "../../src/auth/api-keys/api-key-format.js";
import { createTestApp } from "../../src/test-support/app.js";
import { testApiEnv } from "../../src/test-support/env.js";
import { APP_URL, Dashboard, Outbox, type TestUser } from "./support/dashboard.js";

let database: TestDatabase;
let admin: pg.Pool;
let app: NestExpressApplication;
let dashboard: Dashboard;
let owner: TestUser;
let developer: TestUser;
let viewer: TestUser;
let orgId: string;
const PEPPER = testApiEnv().API_KEY_PEPPER_V1;

const api = () => request(app.getHttpServer());
const as = (user: TestUser, environment = "testnet") => Dashboard.headers(user, environment);
const bearer = (key: string) => ({ Authorization: `Bearer ${key}` });

async function createKey(user: TestUser, body: object = {}) {
  return api()
    .post("/v1/api-keys")
    .set(as(user))
    .send({ name: "Backend", permissions: ["org:read", "deposits:read"], ...body });
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  admin = new pg.Pool({ connectionString: database.urls.superuser, max: 2 });
  const outbox = new Outbox();
  app = await createTestApp({
    env: testApiEnv({ DATABASE_URL_APP: database.urls.app, DATABASE_URL_AUTH: database.urls.auth, APP_URL }),
    emailSender: outbox,
  });
  dashboard = new Dashboard(app, outbox, admin);
  owner = await dashboard.newUser();
  developer = await dashboard.newUser();
  viewer = await dashboard.newUser();
  orgId = await dashboard.newOrganization(owner);
  await dashboard.join(developer, orgId, "developer");
  await dashboard.join(viewer, orgId, "viewer");
});

afterAll(async () => {
  await app?.close();
  await closePool(admin);
  await database?.stop();
});

describe("creating a key", () => {
  it("returns the secret once, stores only its peppered hash, and the key works at once", async () => {
    const created = await createKey(owner, { name: "  Backend (prod)  " });
    expect(created.status).toBe(201);
    const key = created.body;
    expect(key).toMatchObject({
      id: expect.stringMatching(/^key_/),
      object: "api_key",
      name: "Backend (prod)",
      environment: "testnet",
      permissions: ["org:read", "deposits:read"],
      status: "active",
      last_used_at: null,
      expires_at: null,
      revoked_at: null,
    });
    expect(parseApiKey(key.secret)).toEqual({ key: key.secret, prefix: key.prefix, environment: "testnet" });
    expect(key.secret.endsWith(key.last4)).toBe(true);

    const { rows } = await admin.query<{ secret_hash: Buffer; pepper_version: number }>(
      "select secret_hash, pepper_version from api_keys where prefix = $1",
      [key.prefix],
    );
    expect(rows[0]?.pepper_version).toBe(1);
    expect(rows[0]?.secret_hash.equals(hashApiKey(key.secret, PEPPER))).toBe(true);
    const everything = await admin.query("select * from api_keys where prefix = $1", [key.prefix]);
    expect(JSON.stringify(everything.rows)).not.toContain(key.secret.slice(17));

    const whoami = await api().get("/v1/whoami").set(bearer(key.secret));
    expect(whoami.status).toBe(200);
    expect(whoami.body.actor.type).toBe("api_key");
    expect(whoami.body.permissions).toEqual(["org:read", "deposits:read"]);

    // Never again: neither the list nor a revoke shows the secret.
    const list = await api().get("/v1/api-keys").set(as(owner));
    expect(JSON.stringify(list.body)).not.toContain(key.secret.slice(17));
    expect(list.body.data.every((k: object) => !("secret" in k))).toBe(true);
  });

  it("writes an audit entry without the secret", async () => {
    const created = await createKey(owner, { name: "Audited" });
    const { rows } = await admin.query(
      "select actor_type, actor_label, action, target_type, request_id, metadata from audit_logs where action = 'api_key.created' and metadata->>'name' = 'Audited'",
    );
    expect(rows).toEqual([
      {
        actor_type: "user",
        actor_label: owner.email,
        action: "api_key.created",
        target_type: "api_key",
        request_id: expect.stringMatching(/^req_/),
        metadata: {
          name: "Audited",
          prefix: created.body.prefix,
          permissions: ["org:read", "deposits:read"],
          expires_at: null,
        },
      },
    ]);
    expect(JSON.stringify(rows)).not.toContain(created.body.secret.slice(17));
  });

  it("does not let a member give a key more than they hold", async () => {
    // Developers may manage keys but may not move outflows or run reconciliation.
    const escalation = await createKey(developer, {
      permissions: ["deposits:read", "outflows:write", "reconciliation:run"],
    });
    expect(escalation.status).toBe(403);
    expect(escalation.body.code).toBe("permission_denied");
    expect(escalation.body.detail).toContain("outflows:write, reconciliation:run");
    expect((await createKey(developer, { permissions: ["customers:write", "deposit_addresses:write"] })).status).toBe(
      201,
    );
  });

  it("refuses permissions no key may hold, repeats, and bad input", async () => {
    for (const body of [
      { permissions: ["api_keys:write"] },
      { permissions: ["members:write"] },
      { permissions: [] },
      { permissions: ["org:read", "org:read"] },
      { name: "   " },
      { name: "x".repeat(101) },
      { expires_at: "tomorrow" },
      { environment: "mainnet" },
    ]) {
      const response = await createKey(owner, body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(["validation_failed", "unknown_parameter"]).toContain(response.body.code);
    }
    const past = await createKey(owner, { expires_at: new Date(Date.now() - 60_000).toISOString() });
    expect(past.status).toBe(400);
    expect(past.body.errors).toEqual([
      { field: "body.expires_at", code: "invalid_value", message: "must be in the future" },
    ]);
  });

  it("accepts an expiry, after which the key stops working", async () => {
    const expiresAt = new Date(Date.now() + 2_000);
    const created = await createKey(owner, { expires_at: expiresAt.toISOString() });
    expect(created.status).toBe(201);
    expect(created.body.expires_at).toBe(expiresAt.toISOString());
    expect((await api().get("/v1/whoami").set(bearer(created.body.secret))).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    const expired = await api().get("/v1/whoami").set(bearer(created.body.secret));
    expect(expired.body.code).toBe("api_key_expired");
    const listed = (await api().get("/v1/api-keys").set(as(owner))).body.data.find(
      (k: { id: string }) => k.id === created.body.id,
    );
    expect(listed.status).toBe("expired");
  });

  it("is for signed-in members with the permission only, never for a key", async () => {
    expect((await createKey(viewer)).body.code).toBe("permission_denied");
    const fullAccess = await createKey(owner, { permissions: ["org:read", "customers:write", "webhooks:write"] });
    const withKey = await api()
      .post("/v1/api-keys")
      .set(bearer(fullAccess.body.secret))
      .send({ name: "minted", permissions: ["org:read"] });
    expect(withKey.status).toBe(403);
    expect(withKey.body.code).toBe("permission_denied");
    expect((await api().get("/v1/api-keys").set(bearer(fullAccess.body.secret))).status).toBe(403);
  });

  it("makes test keys only in testnet: a test key cannot reach mainnet", async () => {
    const created = await createKey(owner);
    expect(created.body.prefix).toMatch(/^ck_test_/);
    const mainnet = await api()
      .get("/v1/whoami")
      .set({ ...bearer(created.body.secret), "Centrava-Environment": "mainnet" });
    expect(mainnet.status).toBe(400);
    // A mainnet session (and so a live key) needs mainnet enabled.
    const live = await api()
      .post("/v1/api-keys")
      .set(as(owner, "mainnet"))
      .send({ name: "live", permissions: ["org:read"] });
    expect(live.status).toBe(403);
    expect(live.body.code).toBe("environment_disabled");
  });
});

describe("listing keys", () => {
  it("pages through the environment's keys, newest first", async () => {
    // A fresh organization (it becomes the owner's active one), so the page contents are known.
    const org = await dashboard.newOrganization(owner);
    const made: string[] = [];
    for (let i = 0; i < 3; i++) made.push((await createKey(owner, { name: `page ${i}` })).body.id);
    const first = await api().get("/v1/api-keys?limit=2").set(as(owner));
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ object: "list", has_more: true });
    expect(first.body.data.map((k: { id: string }) => k.id)).toEqual([made[2], made[1]]);
    expect(first.body.next_cursor).toBe(made[1]);
    const second = await api().get(`/v1/api-keys?limit=2&starting_after=${first.body.next_cursor}`).set(as(owner));
    expect(second.body).toMatchObject({ has_more: false, next_cursor: null });
    expect(second.body.data.map((k: { id: string }) => k.id)).toEqual([made[0]]);
    // The organization's mainnet keys are not listed in testnet.
    await insertLiveKey(org);
    const again = await api().get("/v1/api-keys").set(as(owner));
    expect(again.body.data.map((k: { id: string }) => k.id)).toEqual([made[2], made[1], made[0]]);
    for (const query of ["limit=0", "limit=101", "starting_after=cus_01jfzq3v8se6fa5gq2k1v0m3xd", "order=asc"]) {
      expect((await api().get(`/v1/api-keys?${query}`).set(as(owner))).status, query).toBe(400);
    }
  });
});

/** A mainnet key made directly in the database (mainnet is switched off in these tests). */
async function insertLiveKey(organization: string): Promise<string> {
  const generated = generateApiKey("mainnet");
  const id = newUuid();
  await admin.query(
    `insert into api_keys (id, org_id, environment, name, prefix, secret_hash, pepper_version, last4, permissions, created_by)
     values ($1, $2, 'mainnet', 'live', $3, $4, 1, $5, '{org:read}', $6)`,
    [id, organization, generated.prefix, hashApiKey(generated.key, PEPPER), generated.last4, owner.id],
  );
  return id;
}

describe("revoking a key", () => {
  it("stops it on the very next request, once, with an audit entry", async () => {
    const created = await createKey(owner);
    expect((await api().get("/v1/whoami").set(bearer(created.body.secret))).status).toBe(200);

    const started = Date.now();
    const revoked = await api().post(`/v1/api-keys/${created.body.id}/revoke`).set(as(owner));
    expect(revoked.status).toBe(200);
    expect(revoked.body).toMatchObject({ id: created.body.id, status: "revoked", revoked_at: expect.any(String) });
    expect(revoked.body).not.toHaveProperty("secret");
    const rejected = await api().get("/v1/whoami").set(bearer(created.body.secret));
    expect(rejected.status).toBe(401);
    expect(rejected.body.code).toBe("api_key_revoked");
    expect(Date.now() - started).toBeLessThan(5_000);

    // Again: nothing changes, no second audit entry.
    const again = await api().post(`/v1/api-keys/${created.body.id}/revoke`).set(as(owner));
    expect(again.status).toBe(200);
    expect(again.body.revoked_at).toBe(revoked.body.revoked_at);
    const { rows } = await admin.query(
      "select actor_label from audit_logs where action = 'api_key.revoked' and metadata->>'prefix' = $1",
      [created.body.prefix],
    );
    expect(rows).toEqual([{ actor_label: owner.email }]);
  });

  it("answers 404 for a key of another organization or environment, or no key at all", async () => {
    const otherOrg = newUuid();
    await admin.query("insert into organizations (id, name, slug) values ($1, 'Other', $2)", [
      otherOrg,
      `o-${otherOrg}`,
    ]);
    const foreign = await insertLiveKey(otherOrg);
    const mainnet = await insertLiveKey(orgId);
    for (const id of [foreign, mainnet, newUuid()]) {
      const response = await api()
        .post(`/v1/api-keys/${toPublicId("key", id as Uuid)}/revoke`)
        .set(as(owner));
      expect(response.status).toBe(404);
      expect(response.body.code).toBe("resource_not_found");
    }
    const { rows } = await admin.query(
      "select count(*)::int as n from api_keys where revoked_at is not null and id = any($1)",
      [[foreign, mainnet]],
    );
    expect(rows[0]?.n).toBe(0);
    expect((await api().post("/v1/api-keys/cus_01jfzq3v8se6fa5gq2k1v0m3xd/revoke").set(as(owner))).status).toBe(400);
  });

  it("needs the dashboard's origin, like every change made with a session", async () => {
    const created = await createKey(owner);
    const { Origin: _origin, ...withoutOrigin } = as(owner);
    const response = await api().post(`/v1/api-keys/${created.body.id}/revoke`).set(withoutOrigin);
    expect(response.body.code).toBe("origin_not_allowed");
  });
});

describe("last_used_at", () => {
  it("is set shortly after a request, and not rewritten within a minute", async () => {
    const created = await createKey(owner);
    await api().get("/v1/whoami").set(bearer(created.body.secret));
    let lastUsed: Date | null = null;
    for (let i = 0; i < 40 && lastUsed === null; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const { rows } = await admin.query<{ last_used_at: Date | null }>(
        "select last_used_at from api_keys where prefix = $1",
        [created.body.prefix],
      );
      lastUsed = rows[0]?.last_used_at ?? null;
    }
    expect(lastUsed).not.toBeNull();
    await api().get("/v1/whoami").set(bearer(created.body.secret));
    await new Promise((resolve) => setTimeout(resolve, 200));
    const { rows } = await admin.query<{ last_used_at: Date }>("select last_used_at from api_keys where prefix = $1", [
      created.body.prefix,
    ]);
    expect(rows[0]?.last_used_at.getTime()).toBe(lastUsed?.getTime());
    const listed = (await api().get("/v1/api-keys").set(as(owner))).body.data.find(
      (k: { id: string }) => k.id === created.body.id,
    );
    expect(listed.last_used_at).toBe(lastUsed?.toISOString());
  });
});

describe("pepper rotation", () => {
  it("hashes new keys with V2 while keys made with V1 keep working", async () => {
    const v1Key = (await createKey(owner)).body.secret as string;
    const rotated = await createTestApp({
      env: testApiEnv({
        DATABASE_URL_APP: database.urls.app,
        DATABASE_URL_AUTH: database.urls.auth,
        APP_URL,
        API_KEY_PEPPER_V2: "test-pepper-v2-".padEnd(40, "x"),
      }),
    });
    try {
      const created = await request(rotated.getHttpServer())
        .post("/v1/api-keys")
        .set(as(owner))
        .send({ name: "v2", permissions: ["org:read"] });
      expect(created.status).toBe(201);
      const { rows } = await admin.query("select pepper_version from api_keys where prefix = $1", [
        created.body.prefix,
      ]);
      expect(rows[0]?.pepper_version).toBe(2);
      for (const key of [v1Key, created.body.secret]) {
        expect((await request(rotated.getHttpServer()).get("/v1/whoami").set(bearer(key))).status).toBe(200);
      }
      // A process without V2 cannot verify V2 keys (it must be rolled out everywhere first).
      expect((await api().get("/v1/whoami").set(bearer(created.body.secret))).status).toBe(401);
    } finally {
      await rotated.close();
    }
  });
});
