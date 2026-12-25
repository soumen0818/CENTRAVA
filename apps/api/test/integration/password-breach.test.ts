// Breached-password check (Have I Been Pwned) inside Better Auth: refused where a password is
// chosen (sign-up, change, reset), never consulted on sign-in, and an outage lets the password
// through. A fake checker stands in for HIBP: tests never call the real service.
import { runMigrations } from "@centrava/db";
import { closePool, startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import type { NestExpressApplication } from "@nestjs/platform-express";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BreachCheckResult, PasswordBreachChecker } from "../../src/auth/password-breach.js";
import { createTestApp } from "../../src/test-support/app.js";
import { testApiEnv } from "../../src/test-support/env.js";
import { APP_URL, cookiesOf, Dashboard, Outbox, PASSWORD, TERMS, type TestUser } from "./support/dashboard.js";

const BREACHED = "password1234567";
const OUTAGE = "hibp cannot be reached";

class FakeChecker implements PasswordBreachChecker {
  readonly checked: string[] = [];
  async check(password: string): Promise<BreachCheckResult> {
    this.checked.push(password);
    if (password === BREACHED) return "breached";
    return password === OUTAGE ? "unknown" : "not_found";
  }
}

let database: TestDatabase;
let admin: pg.Pool;
let app: NestExpressApplication;
let dashboard: Dashboard;
let outbox: Outbox;
let user: TestUser;
const checker = new FakeChecker();

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  admin = new pg.Pool({ connectionString: database.urls.superuser, max: 2 });
  outbox = new Outbox();
  app = await createTestApp({
    env: testApiEnv({ DATABASE_URL_APP: database.urls.app, DATABASE_URL_AUTH: database.urls.auth, APP_URL }),
    emailSender: outbox,
    passwordBreachChecker: checker,
  });
  dashboard = new Dashboard(app, outbox, admin);
  user = await dashboard.newUser();
});

afterAll(async () => {
  await app?.close();
  await closePool(admin);
  await database?.stop();
});

function expectCompromised(response: { status: number; body: { code?: string } }) {
  expect(response.status).toBe(400);
  expect(response.body.code).toBe("PASSWORD_COMPROMISED");
}

describe("breached passwords", () => {
  it("are refused at sign-up, the same way whether or not the email already has an account", async () => {
    expectCompromised(
      await dashboard.auth("/sign-up/email", {
        email: "new-user@example.test",
        password: BREACHED,
        name: "N",
        ...TERMS,
      }),
    );
    expectCompromised(
      await dashboard.auth("/sign-up/email", { email: user.email, password: BREACHED, name: "N", ...TERMS }),
    );
    const { rowCount } = await admin.query("select 1 from users where email = 'new-user@example.test'");
    expect(rowCount).toBe(0);
  });

  it("are refused when changing the password; an HIBP outage lets the new password through", async () => {
    expectCompromised(
      await dashboard.auth("/change-password", { currentPassword: PASSWORD, newPassword: BREACHED }, user.cookie),
    );
    const changed = await dashboard.auth(
      "/change-password",
      { currentPassword: PASSWORD, newPassword: OUTAGE },
      user.cookie,
    );
    expect(changed.status).toBe(200);
    user = { ...user, cookie: cookiesOf(changed) || user.cookie };
  });

  it("are refused when resetting the password", async () => {
    expect(
      (await dashboard.auth("/request-password-reset", { email: user.email, redirectTo: `${APP_URL}/reset-password` }))
        .status,
    ).toBe(200);
    const token = outbox.lastLinkTo(user.email).pathname.split("/").at(-1) as string;
    expectCompromised(await dashboard.auth("/reset-password", { token, newPassword: BREACHED }));
    expect((await dashboard.auth("/reset-password", { token, newPassword: "a fresh long passphrase" })).status).toBe(
      200,
    );
  });

  it("are never checked at sign-in (that would reveal which emails have accounts)", async () => {
    const before = checker.checked.length;
    const unknownEmail = await dashboard.auth("/sign-in/email", { email: "nobody@example.test", password: BREACHED });
    expect(unknownEmail.status).toBe(401);
    const wrongPassword = await dashboard.auth("/sign-in/email", { email: user.email, password: BREACHED });
    expect(wrongPassword.status).toBe(401);
    expect(checker.checked.length).toBe(before);
  });
});
