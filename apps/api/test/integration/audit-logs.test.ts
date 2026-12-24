// The audit log API (P5-T15, security-architecture.md §4, PRD FR-AUD-1/2) against a real
// PostgreSQL: owners and admins read their organization's entries (members of other roles and API
// keys cannot), entries carry public IDs only, environment-scoped entries stay in their
// environment while organization-wide ones show in both, and filters and pages work.
import { runMigrations } from "@centrava/db";
import { closePool, startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import { API_KEY_PRESETS } from "@centrava/schemas";
import type { NestExpressApplication } from "@nestjs/platform-express";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp } from "../../src/test-support/app.js";
import { testApiEnv } from "../../src/test-support/env.js";
import { APP_URL, Dashboard, Outbox, type TestUser } from "./support/dashboard.js";

const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

interface Entry {
  id: string;
  action: string;
  environment: string | null;
  actor: { type: string; id: string | null; label: string };
  target: { type: string; id: string | null } | null;
  request_id: string | null;
  user_agent: string | null;
  metadata: Record<string, unknown>;
}

let database: TestDatabase;
let admin: pg.Pool;
let app: NestExpressApplication;
let dashboard: Dashboard;
let owner: TestUser;
let adminMember: TestUser;
let developer: TestUser;
let orgId: string;
let ownerUserId: string;
let keyId: string;
let keySecret: string;

const api = () => request(app.getHttpServer());
const as = (user: TestUser, environment = "testnet") => Dashboard.headers(user, environment);

async function list(user: TestUser, query = "", environment = "testnet") {
  const response = await api().get(`/v1/audit-logs${query}`).set(as(user, environment));
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body as { data: Entry[]; has_more: boolean; next_cursor: string | null };
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  admin = new pg.Pool({ connectionString: database.urls.superuser, max: 2 });
  const outbox = new Outbox();
  app = await createTestApp({
    env: testApiEnv({
      DATABASE_URL_APP: database.urls.app,
      DATABASE_URL_AUTH: database.urls.auth,
      APP_URL,
      FEATURE_MAINNET: "true",
    }),
    emailSender: outbox,
  });
  dashboard = new Dashboard(app, outbox, admin);
  owner = await dashboard.newUser();
  adminMember = await dashboard.newUser();
  developer = await dashboard.newUser();
  orgId = await dashboard.newOrganization(owner);
  await dashboard.join(adminMember, orgId, "admin");
  await dashboard.join(developer, orgId, "developer");
  await admin.query("update organizations set mainnet_enabled = true where id = $1", [orgId]);

  // A testnet action (API keys belong to one environment) and an organization-wide one.
  const key = await api()
    .post("/v1/api-keys")
    .set(as(owner))
    .set("User-Agent", "audit-log-test/1.0")
    .send({ name: "Audit reader?", permissions: ["org:read"] });
  expect(key.status).toBe(201);
  keyId = key.body.id;
  keySecret = key.body.secret;
  const renamed = await api().patch("/v1/organization").set(as(owner)).send({ name: "Acme Audited" });
  expect(renamed.status).toBe(200);
  ownerUserId = (await api().get("/v1/whoami").set(as(owner))).body.actor.user;
});

afterAll(async () => {
  await app?.close();
  await closePool(admin);
  await database?.stop();
});

describe("GET /v1/audit-logs", () => {
  it("shows owners the organization's entries with public IDs, the request origin, and no secrets", async () => {
    const page = await list(owner);
    const created = page.data.find((entry) => entry.action === "api_key.created");
    expect(created).toMatchObject({
      environment: "testnet",
      actor: { type: "user", id: ownerUserId, label: owner.email },
      target: { type: "api_key", id: keyId },
      user_agent: "audit-log-test/1.0",
      metadata: { name: "Audit reader?", permissions: ["org:read"] },
    });
    expect(created?.id).toMatch(/^aud_/);
    expect(created?.request_id).toEqual(expect.any(String));
    const text = JSON.stringify(page);
    expect(text).not.toContain(keySecret);
    // Test users' email addresses contain a UUID of their own; everything else must be public IDs.
    const withoutEmails = [owner, adminMember, developer].reduce(
      (t, user) => t.replaceAll(user.email, "<email>"),
      text,
    );
    expect(withoutEmails).not.toMatch(UUID_PATTERN);
  });

  it("is readable by admins too", async () => {
    const page = await list(adminMember);
    expect(page.data.map((entry) => entry.action)).toContain("org.settings_changed");
  });

  it("refuses other roles and every API key (no key can hold audit:read)", async () => {
    const asDeveloper = await api().get("/v1/audit-logs").set(as(developer));
    expect(asDeveloper.status).toBe(403);
    expect(asDeveloper.body.code).toBe("permission_denied");

    const full = await api()
      .post("/v1/api-keys")
      .set(as(owner))
      .send({ name: "Full", permissions: API_KEY_PRESETS.full_access });
    expect(full.status, JSON.stringify(full.body)).toBe(201);
    expect(full.body.permissions).not.toContain("audit:read");
    const withKey = await api().get("/v1/audit-logs").set("Authorization", `Bearer ${full.body.secret}`);
    expect(withKey.status).toBe(403);
    expect(withKey.body.code).toBe("permission_denied");
  });

  it("keeps environment entries in their environment and shows organization-wide ones in both", async () => {
    const mainnet = await list(owner, "", "mainnet");
    const actions = mainnet.data.map((entry) => entry.action);
    expect(actions).toContain("org.settings_changed");
    expect(actions).not.toContain("api_key.created");
    for (const entry of mainnet.data) expect(entry.environment).toBeNull();
  });

  it("filters by action and actor", async () => {
    const byAction = await list(owner, "?action=org.settings_changed");
    expect(byAction.data.length).toBeGreaterThan(0);
    for (const entry of byAction.data) expect(entry.action).toBe("org.settings_changed");

    const twoActions = await list(owner, "?action=org.settings_changed&action=api_key.created");
    expect(new Set(twoActions.data.map((entry) => entry.action))).toEqual(
      new Set(["org.settings_changed", "api_key.created"]),
    );

    const byOwner = await list(owner, `?actor=${ownerUserId}`);
    expect(byOwner.data.length).toBeGreaterThan(0);
    for (const entry of byOwner.data) expect(entry.actor.id).toBe(ownerUserId);

    const byKey = await list(owner, `?actor=${keyId}`);
    expect(byKey.data).toEqual([]);
  });

  it("pages newest first with a stable cursor", async () => {
    const all = (await list(owner, "?limit=100")).data;
    expect(all.length).toBeGreaterThanOrEqual(3);
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await list(owner, `?limit=1${cursor === null ? "" : `&starting_after=${cursor}`}`);
      ids.push(...page.data.map((entry) => entry.id));
      cursor = page.next_cursor;
    } while (cursor !== null);
    expect(ids).toEqual(all.map((entry) => entry.id));
  });

  it("rejects unknown actions and malformed actors", async () => {
    const unknown = await api().get("/v1/audit-logs?action=money.stolen").set(as(owner));
    expect(unknown.status).toBe(400);
    const badActor = await api().get("/v1/audit-logs?actor=dst_01jfzq3v8se6fa5gq2k1v0m3xd").set(as(owner));
    expect(badActor.status).toBe(400);
  });
});
