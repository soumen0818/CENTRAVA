// Audit entries against a real PostgreSQL (P5-T07, security-architecture.md §4): one test per
// action the API records today, the fields every entry carries, and that an audited change and
// its entry commit together.
import { runMigrations } from "@centrava/db";
import { closePool, startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import type { NestExpressApplication } from "@nestjs/platform-express";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp } from "../../src/test-support/app.js";
import { testApiEnv } from "../../src/test-support/env.js";
import { APP_URL, cookiesOf, Dashboard, Outbox, PASSWORD, type TestUser } from "./support/dashboard.js";
import { totp } from "./support/totp.js";

interface AuditRow {
  org_id: string;
  environment: string | null;
  actor_type: string;
  actor_id: string;
  actor_label: string;
  action: string;
  target_type: string | null;
  target_id: string | null;
  request_id: string | null;
  ip: string | null;
  user_agent: string | null;
  metadata: Record<string, unknown>;
}

let database: TestDatabase;
let admin: pg.Pool;
let app: NestExpressApplication;
let dashboard: Dashboard;
let owner: TestUser;
let orgA: string;
let orgB: string;

const api = () => request(app.getHttpServer());

async function entries(action: string, actorId?: string): Promise<AuditRow[]> {
  const { rows } = await admin.query<AuditRow>(
    `select org_id, environment, actor_type, actor_id, actor_label, action, target_type, target_id, request_id,
            host(ip) as ip, user_agent, metadata
     from audit_logs where action = $1 and ($2::uuid is null or actor_id = $2) order by created_at, org_id`,
    [action, actorId ?? null],
  );
  return rows;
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
  orgB = await dashboard.newOrganization(owner);
  orgA = await dashboard.newOrganization(owner); // the active one
});

afterAll(async () => {
  await app?.close();
  await closePool(admin);
  await database?.stop();
});

describe("api_key.created (via @Audited)", () => {
  it("records actor, tenant, target, request origin and metadata, never the secret", async () => {
    const created = await api()
      .post("/v1/api-keys")
      .set(Dashboard.headers(owner))
      .set("User-Agent", "audit-test/1.0")
      .send({ name: "Audited", permissions: ["org:read"] });
    expect(created.status).toBe(201);
    const [entry, ...others] = (await entries("api_key.created")).filter((row) => row.metadata["name"] === "Audited");
    expect(others).toHaveLength(0);
    expect(entry).toMatchObject({
      org_id: orgA,
      environment: "testnet",
      actor_type: "user",
      actor_id: owner.id,
      actor_label: owner.email,
      target_type: "api_key",
      request_id: created.headers["centrava-request-id"],
      ip: expect.stringMatching(/127\.0\.0\.1|::1/),
      user_agent: "audit-test/1.0",
      metadata: { name: "Audited", prefix: created.body.prefix, permissions: ["org:read"], expires_at: null },
    });
    const { rows } = await admin.query("select id from api_keys where prefix = $1", [created.body.prefix]);
    expect(entry?.target_id).toBe(rows[0]?.id);
    expect(JSON.stringify(entry)).not.toContain(created.body.secret.slice(17));
  });

  it("rolls the change back when its audit entry cannot be written", async () => {
    // A test-only trigger makes this one audit insert fail.
    await admin.query(`
      create function test_fail_audit() returns trigger language plpgsql as $$
      begin
        if new.metadata->>'name' = 'audit-fails' then raise exception 'audit write failed'; end if;
        return new;
      end $$;
      create trigger test_fail_audit before insert on audit_logs for each row execute function test_fail_audit();
    `);
    try {
      const created = await api()
        .post("/v1/api-keys")
        .set(Dashboard.headers(owner))
        .send({ name: "audit-fails", permissions: ["org:read"] });
      expect(created.status).toBe(500);
      const { rowCount } = await admin.query("select 1 from api_keys where name = 'audit-fails'");
      expect(rowCount).toBe(0);
    } finally {
      await admin.query("drop trigger test_fail_audit on audit_logs; drop function test_fail_audit();");
    }
  });
});

describe("api_key.revoked (via AuditService.record)", () => {
  it("records the first revoke only", async () => {
    const created = await api()
      .post("/v1/api-keys")
      .set(Dashboard.headers(owner))
      .send({ name: "To revoke", permissions: ["org:read"] });
    for (let i = 0; i < 2; i += 1) {
      expect((await api().post(`/v1/api-keys/${created.body.id}/revoke`).set(Dashboard.headers(owner))).status).toBe(
        200,
      );
    }
    const revoked = (await entries("api_key.revoked")).filter((row) => row.metadata["prefix"] === created.body.prefix);
    expect(revoked).toHaveLength(1);
    expect(revoked[0]).toMatchObject({ org_id: orgA, environment: "testnet", actor_id: owner.id });
  });
});

describe("auth.two_factor.enabled / auth.two_factor.disabled (Better Auth)", () => {
  it("records each change once in every organization of the user, organization-wide", async () => {
    const enabled = await dashboard.auth("/two-factor/enable", { password: PASSWORD }, owner.cookie);
    expect(enabled.status).toBe(200);
    // Not enabled yet: setup completes with the first code.
    expect(await entries("auth.two_factor.enabled", owner.id)).toHaveLength(0);
    const secret = new URL(enabled.body.totpURI as string).searchParams.get("secret") as string;
    const verified = await dashboard.auth("/two-factor/verify-totp", { code: totp(secret) }, owner.cookie);
    expect(verified.status).toBe(200);
    owner = { ...owner, cookie: cookiesOf(verified) || owner.cookie };

    const on = await entries("auth.two_factor.enabled", owner.id);
    expect(on.map((row) => row.org_id).sort()).toEqual([orgA, orgB].sort());
    for (const row of on) {
      expect(row).toMatchObject({
        environment: null,
        actor_type: "user",
        actor_label: owner.email,
        target_type: "user",
        target_id: owner.id,
        request_id: verified.headers["centrava-request-id"],
        metadata: { method: "totp" },
      });
    }

    const disabled = await dashboard.auth("/two-factor/disable", { password: PASSWORD }, owner.cookie);
    expect(disabled.status).toBe(200);
    owner = { ...owner, cookie: cookiesOf(disabled) || owner.cookie };
    expect(await entries("auth.two_factor.disabled", owner.id)).toHaveLength(2);
  });

  it("does not record a failed attempt", async () => {
    const before = (await entries("auth.two_factor.disabled", owner.id)).length;
    expect((await dashboard.auth("/two-factor/disable", { password: "wrong password!!" }, owner.cookie)).status).toBe(
      400,
    );
    expect(await entries("auth.two_factor.disabled", owner.id)).toHaveLength(before);
  });
});

describe("session.revoked (Better Auth)", () => {
  /** Better Auth allows 3 sign-ins per 10 s per client address; tests wait for a free slot. */
  async function signIn(user: TestUser): Promise<string> {
    const response = await dashboard.authPatiently("/sign-in/email", { email: user.email, password: PASSWORD });
    expect(response.status).toBe(200);
    return cookiesOf(response);
  }

  it("records every session ended by revoking the others, with the reason", async () => {
    const user = await dashboard.newUser();
    const org = await dashboard.newOrganization(user);
    await signIn(user);
    await signIn(user);
    const { rows: sessions } = await admin.query<{ id: string }>("select id from sessions where user_id = $1", [
      user.id,
    ]);
    expect(sessions.length).toBe(3);
    expect((await dashboard.auth("/revoke-other-sessions", {}, user.cookie)).status).toBe(200);
    const revoked = await entries("session.revoked", user.id);
    expect(revoked).toHaveLength(2);
    for (const row of revoked) {
      expect(row).toMatchObject({ org_id: org, environment: null, target_type: "session" });
      expect(row.metadata).toEqual({ reason: "revoked_others" });
    }
  });

  it("records sessions ended by a password change, but not signing out", async () => {
    const user = await dashboard.newUser();
    await dashboard.newOrganization(user);
    const other = await signIn(user);
    expect((await dashboard.auth("/sign-out", {}, other)).status).toBe(200);
    expect(await entries("session.revoked", user.id)).toHaveLength(0);

    await signIn(user);
    const changed = await dashboard.auth(
      "/change-password",
      { currentPassword: PASSWORD, newPassword: "a brand new passphrase" },
      user.cookie,
    );
    expect(changed.status).toBe(200);
    const revoked = await entries("session.revoked", user.id);
    expect(revoked.length).toBeGreaterThanOrEqual(1);
    expect(revoked.every((row) => row.metadata["reason"] === "password_changed")).toBe(true);
  });

  it("writes nothing for a user without an organization (no tenant to hold it), and does not fail", async () => {
    const loner = await dashboard.newUser();
    await signIn(loner);
    expect((await dashboard.auth("/revoke-other-sessions", {}, loner.cookie)).status).toBe(200);
    expect(await entries("session.revoked", loner.id)).toHaveLength(0);
  });
});
