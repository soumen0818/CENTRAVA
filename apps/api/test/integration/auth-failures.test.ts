// What the sign-in endpoints do when the database fails or two requests collide: the tokens in play
// must not reach the logs, and the answer must be one the caller can act on.
import { Writable } from "node:stream";
import { newUuid } from "@centrava/core";
import { runMigrations } from "@centrava/db";
import { closePool, startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import type { NestExpressApplication } from "@nestjs/platform-express";
import pg from "pg";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createTestApp } from "../../src/test-support/app.js";
import { testApiEnv } from "../../src/test-support/env.js";
import { APP_URL, Dashboard, Outbox, PASSWORD, type TestUser } from "./support/dashboard.js";

let database: TestDatabase;
let admin: pg.Pool;
let app: NestExpressApplication;
let dashboard: Dashboard;
let user: TestUser;
let written = "";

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
      LOG_LEVEL: "info",
    }),
    emailSender: outbox,
    logDestination: new Writable({
      write(chunk, _encoding, done) {
        written += String(chunk);
        done();
      },
    }),
  });
  dashboard = new Dashboard(app, outbox, admin);
  user = await dashboard.newUser();
});

afterAll(async () => {
  await app?.close();
  await closePool(admin);
  await database?.stop();
});

beforeEach(() => {
  written = "";
  for (const method of ["log", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      written += `${args.map((arg) => (arg instanceof Error ? `${arg.stack} ${JSON.stringify(arg)}` : String(arg))).join(" ")}\n`;
    });
  }
});

afterEach(() => vi.restoreAllMocks());

it("a failing database never puts session or reset tokens, or addresses, in the log", async () => {
  const { rows } = await admin.query<{ token: string }>("select token from sessions where user_id = $1", [user.id]);
  const sessionToken = rows[0]?.token as string;
  const resetToken = `reset-${newUuid()}`;
  const tables = ["sessions", "verifications", "users"];
  for (const table of tables) await admin.query(`alter table ${table} rename to ${table}_away`);
  try {
    const session = await request(app.getHttpServer()).get("/v1/auth/get-session").set("Cookie", user.cookie);
    expect(session.status).toBeGreaterThanOrEqual(500);
    expect((await dashboard.auth("/reset-password", { token: resetToken, newPassword: PASSWORD })).status).toBe(500);
    const signIn = await dashboard.authPatiently("/sign-in/email", { email: user.email, password: PASSWORD });
    expect(signIn.status).toBe(500);
    expect((await request(app.getHttpServer()).get("/v1/customers").set(Dashboard.headers(user))).status).toBe(500);
  } finally {
    for (const table of tables) await admin.query(`alter table ${table}_away rename to ${table}`);
  }
  expect(written).toContain("Failed query");
  for (const secret of [sessionToken, resetToken, user.email, PASSWORD]) expect(written).not.toContain(secret);
});

it("two people taking the same URL name at once: one gets it, the other is told", async () => {
  const slug = `twice-${newUuid().slice(-12)}`;
  const create = () => dashboard.auth("/organization/create", { name: "Twice", slug }, user.cookie);
  const answers = await Promise.all([create(), create(), create(), create()]);
  const statuses = answers.map((answer) => answer.status);
  expect(statuses.filter((status) => status === 200)).toHaveLength(1);
  expect(Math.max(...statuses)).toBeLessThan(500);
  for (const answer of answers.filter(({ status }) => status !== 200)) {
    expect(["ORGANIZATION_ALREADY_EXISTS", "ORGANIZATION_SLUG_ALREADY_TAKEN"]).toContain(answer.body.code);
  }
});
