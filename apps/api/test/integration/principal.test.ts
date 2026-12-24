// Principal resolution and the access guard against a real PostgreSQL (P5-T03): dashboard sessions
// (role, active organization, environment header, CSRF origin rule, required 2FA) and API keys
// (verification, revocation, expiry, environments, permissions).
import { newUuid, toPublicId, type Uuid } from "@centrava/core";
import { runMigrations } from "@centrava/db";
import { closePool, startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import { defineRoute } from "@centrava/schemas";
import { Controller } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  assembleApiKey,
  generateApiKey,
  hashApiKey,
  type KeyEnvironment,
} from "../../src/auth/api-keys/api-key-format.js";
import { Route } from "../../src/http/route.js";
import { createTestApp } from "../../src/test-support/app.js";
import { testApiEnv } from "../../src/test-support/env.js";
import { APP_URL, Dashboard, Outbox, type TestUser } from "./support/dashboard.js";

const PEPPER = testApiEnv().API_KEY_PEPPER_V1;

const ok = z.object({ ok: z.literal(true) });
const readKeys = defineRoute({
  operationId: "testReadKeys",
  method: "get",
  path: "/v1/test-keys",
  tag: "Health",
  summary: "Needs api_keys:read",
  access: { permission: "api_keys:read" },
  response: { status: 200, description: "OK.", schema: ok },
});
const writeCustomers = defineRoute({
  operationId: "testWriteCustomers",
  method: "post",
  path: "/v1/test-customers",
  tag: "Health",
  summary: "Needs customers:write",
  access: { permission: "customers:write" },
  response: { status: 200, description: "OK.", schema: ok },
});

@Controller()
class TestController {
  @Route(readKeys)
  keys() {
    return { ok: true };
  }

  @Route(writeCustomers)
  customers() {
    return { ok: true };
  }
}

let database: TestDatabase;
let admin: pg.Pool;
let app: NestExpressApplication;
let dashboard: Dashboard;

/** Organization created through Better Auth by `owner`; `viewer` is added as a viewer. */
const ORG = { id: "" as Uuid };
const ORG_B = newUuid();
let owner: TestUser;
let viewer: TestUser;

const authPost = (path: string, body: object, cookie?: string) => dashboard.auth(path, body, cookie);

function whoami(headers: Record<string, string>) {
  return request(app.getHttpServer()).get("/v1/whoami").set(headers);
}

const session = (user: { cookie: string }, environment = "testnet") => ({
  Cookie: user.cookie,
  "Centrava-Environment": environment,
});

/** Stores a key the way key creation will (P5-T04): only the prefix and the peppered hash. */
async function insertKey(
  options: {
    orgId?: string;
    environment?: KeyEnvironment;
    permissions?: string[];
    revoked?: boolean;
    expiresAt?: Date;
    pepper?: string;
  } = {},
): Promise<{ id: string; key: string; prefix: string }> {
  const environment = options.environment ?? "testnet";
  const generated = generateApiKey(environment);
  const id = newUuid();
  await admin.query(
    `insert into api_keys (id, org_id, environment, name, prefix, secret_hash, pepper_version, last4, permissions,
       created_by, created_at, expires_at, revoked_at, revoked_by)
     values ($1, $2, $3, 'test key', $4, $5, 1, $6, $7, $8, now() - interval '1 day', $9, $10, $11)`,
    [
      id,
      options.orgId ?? ORG.id,
      environment,
      generated.prefix,
      hashApiKey(generated.key, options.pepper ?? PEPPER),
      generated.last4,
      options.permissions ?? ["org:read", "deposits:read"],
      owner.id,
      options.expiresAt ?? null,
      options.revoked === true ? new Date() : null,
      options.revoked === true ? owner.id : null,
    ],
  );
  return { id, key: generated.key, prefix: generated.prefix };
}

const bearer = (key: string) => ({ Authorization: `Bearer ${key}` });

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  admin = new pg.Pool({ connectionString: database.urls.superuser, max: 2 });
  const outbox = new Outbox();
  app = await createTestApp({
    env: testApiEnv({ DATABASE_URL_APP: database.urls.app, DATABASE_URL_AUTH: database.urls.auth, APP_URL }),
    emailSender: outbox,
    controllers: [TestController],
  });
  dashboard = new Dashboard(app, outbox, admin);
  owner = await dashboard.newUser();
  viewer = await dashboard.newUser();
  const created = await authPost("/organization/create", { name: "Acme", slug: `acme-${newUuid()}` }, owner.cookie);
  expect(created.status).toBe(200);
  ORG.id = created.body.id;
  await admin.query("insert into organizations (id, name, slug) values ($1, 'Other', $2)", [ORG_B, `other-${ORG_B}`]);
});

afterAll(async () => {
  await app?.close();
  await closePool(admin);
  await database?.stop();
});

describe("dashboard sessions", () => {
  it("resolve to the active organization, the environment header and the member's role", async () => {
    const response = await whoami(session(owner));
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      object: "auth_context",
      organization: expect.stringMatching(/^org_[0-9a-z]{26}$/),
      environment: "testnet",
      actor: { type: "user", user: expect.stringMatching(/^usr_/), role: "owner" },
    });
    expect(response.body.permissions).toContain("org:enable_mainnet");
    expect(response.body.permissions).not.toContain("indexer:replay");
  });

  it("need the Centrava-Environment header", async () => {
    for (const headers of [{ Cookie: owner.cookie }, session(owner, "production"), session(owner, "TESTNET")]) {
      const response = await whoami(headers);
      expect(response.status).toBe(400);
      expect(response.body.code).toBe("invalid_request");
    }
  });

  it("cannot use mainnet while it is switched off", async () => {
    const response = await whoami(session(owner, "mainnet"));
    expect(response.status).toBe(403);
    expect(response.body.code).toBe("environment_disabled");
  });

  it("need an active organization, of which the user is still a member", async () => {
    // The viewer has no organization yet.
    const none = await whoami(session(viewer));
    expect(none.status).toBe(403);
    expect(none.body.code).toBe("no_active_organization");

    await admin.query("insert into members (id, organization_id, user_id, role) values ($1, $2, $3, 'viewer')", [
      newUuid(),
      ORG.id,
      viewer.id,
    ]);
    const active = await authPost("/organization/set-active", { organizationId: ORG.id }, viewer.cookie);
    expect(active.status).toBe(200);
    const member = await whoami(session(viewer));
    expect(member.status).toBe(200);
    expect(member.body.actor.role).toBe("viewer");
    expect(member.body.permissions).not.toContain("events:read");

    // Removed from the organization: the session no longer gives access to it.
    await admin.query("delete from members where user_id = $1", [viewer.id]);
    const removed = await whoami(session(viewer));
    expect(removed.status).toBe(403);
    expect(removed.body.code).toBe("no_active_organization");
    await admin.query("insert into members (id, organization_id, user_id, role) values ($1, $2, $3, 'viewer')", [
      newUuid(),
      ORG.id,
      viewer.id,
    ]);
  });

  it("act in the organization named by Centrava-Organization, whatever the active one is", async () => {
    // Creating a second organization makes it the session's active one.
    const second = await authPost("/organization/create", { name: "Beta", slug: `beta-${newUuid()}` }, owner.cookie);
    expect(second.status).toBe(200);
    const orgA = toPublicId("org", ORG.id);
    const orgB = toPublicId("org", second.body.id);

    // Two tabs on two organizations: each request acts in the organization its header names.
    const tabA = await whoami({ ...session(owner), "Centrava-Organization": orgA });
    expect(tabA.status).toBe(200);
    expect(tabA.body.organization).toBe(orgA);
    const tabB = await whoami({ ...session(owner), "Centrava-Organization": orgB });
    expect(tabB.body.organization).toBe(orgB);
    const again = await whoami({ ...session(owner), "Centrava-Organization": orgA });
    expect(again.body.organization).toBe(orgA);

    // An organization the member does not belong to is refused like no organization at all.
    const foreign = await whoami({ ...session(owner), "Centrava-Organization": toPublicId("org", ORG_B) });
    expect(foreign.status).toBe(403);
    expect(foreign.body.code).toBe("no_active_organization");
    const unknown = await whoami({ ...session(owner), "Centrava-Organization": toPublicId("org", newUuid()) });
    expect(unknown.status).toBe(403);
    expect(unknown.body.code).toBe("no_active_organization");

    // Anything but an organization ID is a bad request, not a fallback to the active one.
    for (const bad of ["acme", ORG.id, toPublicId("cus", ORG.id), ""]) {
      const response = await whoami({ ...session(owner), "Centrava-Organization": bad });
      expect(response.status, bad).toBe(400);
      expect(response.body.code).toBe("invalid_request");
    }

    // Changes named by the header still need the dashboard's origin.
    const write = await request(app.getHttpServer())
      .post("/v1/test-customers")
      .set({ ...session(owner), "Centrava-Organization": orgA, Origin: "https://evil.example" });
    expect(write.status).toBe(403);
    expect(write.body.code).toBe("origin_not_allowed");

    // Leave the owner's active organization as the other tests expect it.
    expect((await authPost("/organization/set-active", { organizationId: ORG.id }, owner.cookie)).status).toBe(200);
  });

  it("follow role changes on the next request", async () => {
    const denied = await request(app.getHttpServer()).get("/v1/test-keys").set(session(viewer));
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe("permission_denied");
    expect(denied.body.detail).toContain("api_keys:read");
    await admin.query("update members set role = 'developer' where user_id = $1", [viewer.id]);
    expect((await request(app.getHttpServer()).get("/v1/test-keys").set(session(viewer))).status).toBe(200);
    await admin.query("update members set role = 'viewer' where user_id = $1", [viewer.id]);
  });

  it("change data only from the dashboard's origin (CSRF)", async () => {
    const post = (origin?: string) => {
      const req = request(app.getHttpServer()).post("/v1/test-customers").set(session(owner));
      return origin === undefined ? req : req.set("Origin", origin);
    };
    for (const origin of [undefined, "https://evil.example", "http://localhost:3000.evil.example", "null"]) {
      const response = await post(origin);
      expect(response.status, String(origin)).toBe(403);
      expect(response.body.code).toBe("origin_not_allowed");
    }
    expect((await post(APP_URL)).status).toBe(200);
    // API keys are not browser credentials: no origin rule.
    const { key } = await insertKey({ permissions: ["customers:write"] });
    expect((await request(app.getHttpServer()).post("/v1/test-customers").set(bearer(key))).status).toBe(200);
  });

  it("need two-factor authentication when the organization requires it", async () => {
    await admin.query("update organizations set require_2fa = true where id = $1", [ORG.id]);
    try {
      const response = await whoami(session(owner));
      expect(response.status).toBe(403);
      expect(response.body.code).toBe("two_factor_required");
      // API keys are unaffected: 2FA protects people's sign-in.
      const { key } = await insertKey();
      expect((await whoami(bearer(key))).status).toBe(200);
    } finally {
      await admin.query("update organizations set require_2fa = false where id = $1", [ORG.id]);
    }
  });

  it("are refused without a session or key, with a challenge", async () => {
    const response = await whoami({ "Centrava-Environment": "testnet", Cookie: "centrava.session_token=forged.value" });
    expect(response.status).toBe(401);
    expect(response.body.code).toBe("unauthenticated");
    expect(response.headers["www-authenticate"]).toBe('Bearer realm="Centrava"');
  });
});

describe("API keys", () => {
  it("resolve to their organization, environment and permissions", async () => {
    const { key } = await insertKey({ permissions: ["deposits:read", "org:read"] });
    const response = await whoami(bearer(key));
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      environment: "testnet",
      actor: { type: "api_key", api_key: expect.stringMatching(/^key_/) },
      permissions: ["org:read", "deposits:read"],
    });
    expect(response.body.organization).toBe((await whoami(session(owner))).body.organization);
  });

  it("never hold a permission keys may not have, even if the row lists it", async () => {
    const { key } = await insertKey({ permissions: ["org:read", "api_keys:write", "members:write", "nonsense"] });
    const response = await whoami(bearer(key));
    expect(response.body.permissions).toEqual(["org:read"]);
    expect((await request(app.getHttpServer()).get("/v1/test-keys").set(bearer(key))).status).toBe(403);
  });

  it("are rejected with one message when unknown or wrong, whatever part is wrong", async () => {
    const real = await insertKey();
    const other = generateApiKey("testnet");
    // Right prefix, another secret (with a valid checksum, so it reaches the database).
    const forged = assembleApiKey(real.prefix, generateApiKey("testnet").key.slice(17, 60));
    const wrongPepper = await insertKey({ pepper: "another-pepper-0123456789abcdef01234567" });
    const details = new Set<string>();
    for (const key of [other.key, forged, wrongPepper.key]) {
      const response = await whoami(bearer(key));
      expect(response.status).toBe(401);
      expect(response.body.code).toBe("unauthenticated");
      details.add(response.body.detail);
    }
    expect(details.size).toBe(1);
  });

  it("stop working as soon as they are revoked, and after they expire", async () => {
    const { key, id } = await insertKey();
    expect((await whoami(bearer(key))).status).toBe(200);
    await admin.query("update api_keys set revoked_at = now(), revoked_by = created_by where id = $1", [id]);
    const revoked = await whoami(bearer(key));
    expect(revoked.status).toBe(401);
    expect(revoked.body.code).toBe("api_key_revoked");

    const expired = await insertKey({ expiresAt: new Date(Date.now() - 1000) });
    const response = await whoami(bearer(expired.key));
    expect(response.status).toBe(401);
    expect(response.body.code).toBe("api_key_expired");
  });

  it("win over a session cookie, and must agree with Centrava-Environment if it is sent", async () => {
    const { key } = await insertKey();
    const both = await whoami({ ...bearer(key), Cookie: owner.cookie });
    expect(both.body.actor.type).toBe("api_key");
    const same = await whoami({ ...bearer(key), "Centrava-Environment": "testnet" });
    expect(same.status).toBe(200);
    // A test key cannot be pointed at mainnet.
    const mismatch = await whoami({ ...bearer(key), "Centrava-Environment": "mainnet" });
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.code).toBe("invalid_request");
  });

  it("must agree with Centrava-Organization if it is sent", async () => {
    const { key } = await insertKey();
    const same = await whoami({ ...bearer(key), "Centrava-Organization": toPublicId("org", ORG.id) });
    expect(same.status).toBe(200);
    const other = await whoami({ ...bearer(key), "Centrava-Organization": toPublicId("org", ORG_B) });
    expect(other.status).toBe(400);
    expect(other.body.code).toBe("invalid_request");
  });

  it("belong to their own organization only", async () => {
    const { key } = await insertKey({ orgId: ORG_B });
    const response = await whoami(bearer(key));
    expect(response.status).toBe(200);
    expect(response.body.organization).not.toBe((await whoami(session(owner))).body.organization);
  });

  it("for mainnet need both the platform switch and the organization's switch", async () => {
    const live = await insertKey({ environment: "mainnet" });
    const off = await whoami(bearer(live.key));
    expect(off.status).toBe(403);
    expect(off.body.code).toBe("environment_disabled");

    const mainnetApp = await createTestApp({
      env: testApiEnv({
        DATABASE_URL_APP: database.urls.app,
        DATABASE_URL_AUTH: database.urls.auth,
        APP_URL,
        FEATURE_MAINNET: "true",
      }),
    });
    try {
      const call = () => request(mainnetApp.getHttpServer()).get("/v1/whoami").set(bearer(live.key));
      expect((await call()).body.code).toBe("environment_disabled");
      await admin.query("update organizations set mainnet_enabled = true where id = $1", [ORG.id]);
      const on = await call();
      expect(on.status).toBe(200);
      expect(on.body.environment).toBe("mainnet");
    } finally {
      await admin.query("update organizations set mainnet_enabled = false where id = $1", [ORG.id]);
      await mainnetApp.close();
    }
  });
});
