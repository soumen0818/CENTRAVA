// Better Auth in the real API against a real PostgreSQL (P5-T02): the sign-up → verify → sign-in →
// create organization flow, and the security choices around it (security-architecture.md §1.1).
import { Writable } from "node:stream";
import { runMigrations } from "@centrava/db";
import { closePool, startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import type { NestExpressApplication } from "@nestjs/platform-express";
import pg from "pg";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EmailMessage, EmailSender } from "../../src/auth/email/email-sender.js";
import { createTestApp } from "../../src/test-support/app.js";
import { testApiEnv } from "../../src/test-support/env.js";
import { TERMS } from "./support/dashboard.js";
import { totp } from "./support/totp.js";

const APP_URL = "http://localhost:3000";
const PASSWORD = "correct horse battery staple";
const DAY_MS = 24 * 60 * 60 * 1000;

/** Captures outgoing email instead of sending it. */
class MemoryEmailSender implements EmailSender {
  readonly sent: EmailMessage[] = [];

  async send(message: EmailMessage): Promise<void> {
    this.sent.push(message);
  }

  /** The single link in each message sent to `to`, oldest first. */
  linksTo(to: string): URL[] {
    return this.sent
      .filter((m) => m.to === to)
      .map((message) => {
        const links = message.text.match(/https?:\/\/\S+/g) ?? [];
        expect(links).toHaveLength(1);
        return new URL(links[0] as string);
      });
  }

  lastLinkTo(to: string): URL {
    const link = this.linksTo(to).at(-1);
    if (link === undefined) throw new Error(`no email sent to ${to}`);
    return link;
  }
}

let database: TestDatabase;
/** Superuser, to inspect rows the service roles cannot see (members are tenant data under RLS). */
let admin: pg.Pool;

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  admin = new pg.Pool({ connectionString: database.urls.superuser, max: 2 });
});

afterAll(async () => {
  await closePool(admin);
  await database?.stop();
});

// Better Auth limits sign-in and sign-up to 3 requests per 10 s per client address, in memory. Every
// test gets its own application, so the limits of one test do not affect the next.
let app: NestExpressApplication;
let email: MemoryEmailSender;
/** Everything the API logged during the test. */
let logs: string[];

beforeEach(async () => {
  email = new MemoryEmailSender();
  logs = [];
  const logDestination = new Writable({
    write(chunk, _encoding, done) {
      logs.push(String(chunk));
      done();
    },
  });
  app = await createTestApp({
    env: testApiEnv({
      DATABASE_URL_APP: database.urls.app,
      DATABASE_URL_AUTH: database.urls.auth,
      APP_URL,
      LOG_LEVEL: "info",
    }),
    emailSender: email,
    logDestination,
  });
});

afterEach(async () => {
  await app?.close();
});

let counter = 0;
const uniqueEmail = () => `user${++counter}-${Date.now()}@example.test`;

/** A browser request from the dashboard origin (Better Auth checks Origin on state-changing calls). */
function post(path: string, body: object, cookie?: string) {
  const req = request(app.getHttpServer()).post(`/v1/auth${path}`).set("Origin", APP_URL).send(body);
  return cookie === undefined ? req : req.set("Cookie", cookie);
}

function get(path: string, cookie?: string) {
  const req = request(app.getHttpServer()).get(`/v1/auth${path}`).set("Origin", APP_URL);
  return cookie === undefined ? req : req.set("Cookie", cookie);
}

/** The cookies set by a response, as one Cookie header value. */
function cookiesOf(response: request.Response): string {
  const setCookie = response.headers["set-cookie"] as unknown as string[] | undefined;
  return (setCookie ?? []).map((c) => c.split(";")[0]).join("; ");
}

async function signUp(address: string): Promise<void> {
  const response = await post("/sign-up/email", { email: address, password: PASSWORD, name: "Test User", ...TERMS });
  expect(response.status).toBe(200);
  expect(cookiesOf(response)).toBe("");
}

async function verify(address: string): Promise<void> {
  const link = email.lastLinkTo(address);
  expect(link.origin + link.pathname).toBe("http://localhost:4000/v1/auth/verify-email");
  const response = await get(`/verify-email${link.search}`);
  expect([200, 302]).toContain(response.status);
}

async function signIn(address: string, headers: Record<string, string> = {}): Promise<string> {
  const response = await post("/sign-in/email", { email: address, password: PASSWORD }).set(headers);
  expect(response.status).toBe(200);
  const cookie = cookiesOf(response);
  expect(cookie).toMatch(/^centrava\.session_token=/);
  return cookie;
}

async function verifiedUser(): Promise<{ address: string; cookie: string }> {
  const address = uniqueEmail();
  await signUp(address);
  await verify(address);
  return { address, cookie: await signIn(address) };
}

async function userId(address: string): Promise<string> {
  const { rows } = await admin.query<{ id: string }>("select id from users where email = $1", [address]);
  return rows[0]?.id as string;
}

describe("sign-up → verify → sign-in → create organization", () => {
  it("works end to end and makes the creator the owner", async () => {
    const address = uniqueEmail();
    await signUp(address);
    expect(email.sent).toHaveLength(1);
    expect(email.sent[0]?.subject).toMatch(/^\[Centrava testnet\]/);

    // Before verification: no session.
    const early = await post("/sign-in/email", { email: address, password: PASSWORD });
    expect(early.status).toBe(403);
    expect(cookiesOf(early)).not.toMatch(/session_token/);

    await verify(address);
    const cookie = await signIn(address);

    const session = await get("/get-session", cookie);
    expect(session.status).toBe(200);
    expect(session.body.user).toMatchObject({ email: address, emailVerified: true });

    // The slug names the organization in dashboard URLs: URL-safe, and never one of its own paths.
    for (const slug of ["sign-in", "api", "Acme", "acme payments", "acme/x"]) {
      const refused = await post("/organization/create", { name: "Acme Payments", slug }, cookie);
      expect(refused.status, slug).toBe(400);
      expect(refused.body.code, slug).toBe("INVALID_ORGANIZATION_SLUG");
    }

    const created = await post("/organization/create", { name: "Acme Payments", slug: `acme-${counter}` }, cookie);
    expect(created.status).toBe(200);
    const orgId = created.body.id as string;
    expect(orgId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/); // UUIDv7, like every other table

    const { rows } = await admin.query("select user_id, role from members where organization_id = $1", [orgId]);
    expect(rows).toEqual([{ user_id: await userId(address), role: "owner" }]);

    const role = await get(`/organization/get-active-member-role?organizationId=${orgId}`, cookie);
    expect(role.status).toBe(200);
    expect(role.body.role).toBe("owner");
  });

  it("stores the password as a scrypt hash, never in plain text", async () => {
    const { address } = await verifiedUser();
    const { rows } = await admin.query<{ password: string }>(
      "select a.password from accounts a join users u on u.id = a.user_id where u.email = $1",
      [address],
    );
    expect(rows[0]?.password).not.toContain(PASSWORD);
    expect(rows[0]?.password).toMatch(/^scrypt\$32768\$8\$3\$/); // password-hash.ts
  });

  it("rejects passwords shorter than 12 characters", async () => {
    const response = await post("/sign-up/email", {
      email: uniqueEmail(),
      password: "short-pass1",
      name: "x",
      ...TERMS,
    });
    expect(response.status).toBe(400);
  });

  it("creates no account without accepting the terms in force, and answers the same for a known address", async () => {
    const { address: known } = await verifiedUser();
    const unknown = uniqueEmail();
    // Two requests: more would meet the limit on sign-ups.
    for (const [address, terms] of [
      [unknown, {}],
      [known, { acceptedTermsVersion: "2020-01-01" }],
    ] as const) {
      const response = await post("/sign-up/email", { email: address, password: PASSWORD, name: "x", ...terms });
      expect(response.status).toBe(400);
      expect(response.body.code).toBe("TERMS_NOT_ACCEPTED");
    }
    expect((await admin.query("select 1 from users where email = $1", [unknown])).rowCount).toBe(0);
  });

  it("keeps the accepted version and the time, out of reach of requests and of the auth role", async () => {
    const forged = await post("/sign-up/email", {
      email: uniqueEmail(),
      password: PASSWORD,
      name: "x",
      ...TERMS,
      termsAcceptedAt: "2020-01-01T00:00:00Z",
    });
    expect(forged.status).toBe(400);

    const { address, cookie } = await verifiedUser();
    const stored = () =>
      admin
        .query("select terms_version, terms_accepted_at from users where email = $1", [address])
        .then((r) => r.rows[0]);
    const before = await stored();
    expect(before.terms_version).toBe(TERMS["acceptedTermsVersion"]);
    expect(Date.now() - before.terms_accepted_at.getTime()).toBeLessThan(60_000);
    const session = await get("/get-session", cookie);
    expect(JSON.stringify(session.body)).not.toMatch(/terms/i);
    expect((await post("/update-user", { termsVersion: "none" }, cookie)).status).toBe(400);
    expect(await stored()).toEqual(before);
    const { rows } = await admin.query(
      "select has_column_privilege('centrava_auth', 'users', c, 'UPDATE') as allowed from unnest(array['terms_version', 'terms_accepted_at']) c",
    );
    expect(rows).toEqual([{ allowed: false }, { allowed: false }]);
  });

  it("does not reveal whether an address is already registered", async () => {
    const { address } = await verifiedUser();
    const again = await post("/sign-up/email", { email: address, password: PASSWORD, name: "Someone Else", ...TERMS });
    const fresh = await post("/sign-up/email", {
      email: uniqueEmail(),
      password: PASSWORD,
      name: "Someone Else",
      ...TERMS,
    });
    expect(again.status).toBe(fresh.status);
  });

  it("does not let a user with an unverified address create an organization", async () => {
    const address = uniqueEmail();
    await signUp(address);
    // Mark verified only long enough to get a session, then unverify (the address changed hands).
    await admin.query("update users set email_verified = true where email = $1", [address]);
    const cookie = await signIn(address);
    await admin.query("update users set email_verified = false where email = $1", [address]);
    const response = await post("/organization/create", { name: "Nope", slug: `nope-${counter}` }, cookie);
    expect(response.status).toBe(403);
  });
});

describe("sessions", () => {
  it("records the real client address, not one the client claims", async () => {
    const address = uniqueEmail();
    await signUp(address);
    await verify(address);
    await signIn(address, { "X-Centrava-Client-Ip": "203.0.113.7", "X-Forwarded-For": "203.0.113.8" });
    const { rows } = await admin.query<{ ip_address: string | null }>(
      "select s.ip_address from sessions s join users u on u.id = s.user_id where u.email = $1",
      [address],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.ip_address).not.toBeNull();
    expect(rows[0]?.ip_address).not.toMatch(/203\.0\.113\./);
  });

  it("lets a team behind one address keep reading its sessions, while other endpoints stay at 100", async () => {
    const statuses = async (path: string) => {
      const all: number[] = [];
      for (let i = 0; i < 130; i++) all.push((await get(path)).status);
      return all;
    };
    expect((await statuses("/get-session")).filter((status) => status === 429)).toEqual([]);
    expect(await statuses("/organization/list")).not.toContain(429);
    expect((await statuses("/organization/list-user-invitations")).filter((status) => status === 429)).toHaveLength(30);
  });

  it("sets an httpOnly, SameSite=Lax session cookie", async () => {
    const address = uniqueEmail();
    await signUp(address);
    await verify(address);
    const response = await post("/sign-in/email", { email: address, password: PASSWORD });
    const session = (response.headers["set-cookie"] as unknown as string[]).find((c) =>
      c.startsWith("centrava.session_token="),
    );
    expect(session).toMatch(/HttpOnly/i);
    expect(session).toMatch(/SameSite=Lax/i);
  });

  it("never lasts more than 30 days after it was created, however it is updated", async () => {
    const { address } = await verifiedUser();
    const where = "where user_id = (select id from users where email = $1)";
    const auth = new pg.Client({ connectionString: database.urls.auth });
    await auth.connect();
    try {
      // Better Auth's role may slide expires_at forward, but not past created_at + 30 days ...
      const { rows } = await auth.query<{ created: Date; expires: Date }>(
        `update sessions set expires_at = now() + interval '1 year' ${where}
         returning created_at as created, expires_at as expires`,
        [address],
      );
      expect(rows).toHaveLength(1);
      const [row] = rows as [{ created: Date; expires: Date }];
      expect(row.expires.getTime() - row.created.getTime()).toBe(30 * DAY_MS);
      // ... and may not move created_at at all.
      await expect(auth.query(`update sessions set created_at = now() ${where}`, [address])).rejects.toMatchObject({
        code: "42501",
      });
    } finally {
      await auth.end();
    }
    // Even a role that may write created_at cannot move it: the trigger keeps the original.
    const moved = await admin.query<{ created: Date }>(
      `update sessions set created_at = now() + interval '1 year' ${where} returning created_at as created`,
      [address],
    );
    expect(moved.rows[0]?.created.getTime()).toBeLessThan(Date.now());
  });

  it("revokes every session when the password is reset", async () => {
    const { address, cookie } = await verifiedUser();
    const requested = await post("/request-password-reset", {
      email: address,
      redirectTo: `${APP_URL}/reset-password`,
    });
    expect(requested.status).toBe(200);
    const link = email.lastLinkTo(address);
    const token = link.pathname.split("/").at(-1) as string;
    expect(link.pathname).toBe(`/v1/auth/reset-password/${token}`);
    // Opening the link checks the token and redirects to the dashboard's reset page.
    const opened = await get(`/reset-password/${token}${link.search}`);
    expect(opened.status).toBe(302);
    expect(opened.headers["location"]).toBe(`${APP_URL}/reset-password?token=${token}`);

    const reset = await post("/reset-password", { token, newPassword: "a whole new passphrase" });
    expect(reset.status).toBe(200);

    const session = await get("/get-session", cookie);
    expect(session.body).toBeNull();
    // Neither token reached the logs (they are valid for an hour).
    const verifyToken = email.linksTo(address)[0]?.searchParams.get("token");
    expect(verifyToken).toBeTruthy();
    expect(logs.join("")).toContain("/v1/auth/reset-password/[REDACTED]");
    expect(logs.join("")).not.toContain(token);
    expect(logs.join("")).not.toContain(verifyToken as string);
    const signedIn = await post("/sign-in/email", { email: address, password: "a whole new passphrase" });
    expect(signedIn.status).toBe(200);
  });
});

describe("password change", () => {
  it("signs out every other session, even when the client asks to keep them", async () => {
    const { address, cookie: other } = await verifiedUser();
    const current = await signIn(address);
    const changed = await post(
      "/change-password",
      { currentPassword: PASSWORD, newPassword: "another long passphrase", revokeOtherSessions: false },
      current,
    );
    expect(changed.status).toBe(200);
    expect((await get("/get-session", other)).body).toBeNull();
    // The session that made the change is replaced by a new one (in the response's cookie).
    const renewed = cookiesOf(changed) || current;
    expect((await get("/get-session", renewed)).body?.user?.email).toBe(address);
  });
});

describe("two-factor authentication (TOTP)", () => {
  it("enables 2FA, stores the secret and backup codes encrypted, and then requires a code", async () => {
    const { address, cookie } = await verifiedUser();
    const enabled = await post("/two-factor/enable", { password: PASSWORD }, cookie);
    expect(enabled.status).toBe(200);
    const totpUri = new URL(enabled.body.totpURI as string);
    expect(decodeURIComponent(totpUri.pathname)).toContain("Centrava (testnet)");
    const secret = totpUri.searchParams.get("secret") as string;
    const backupCodes = enabled.body.backupCodes as string[];
    expect(backupCodes.length).toBeGreaterThan(0);

    const { rows } = await admin.query<{ secret: string; backup_codes: string }>(
      "select t.secret, t.backup_codes from two_factors t join users u on u.id = t.user_id where u.email = $1",
      [address],
    );
    expect(rows).toHaveLength(1);
    for (const code of backupCodes) expect(rows[0]?.backup_codes).not.toContain(code);
    expect(rows[0]?.backup_codes).not.toMatch(/^\[/); // not a JSON list of plain codes
    expect(rows[0]?.secret).not.toBe(secret);

    // Enabling completes only once a code from the authenticator app is verified.
    const confirmed = await post("/two-factor/verify-totp", { code: totp(secret) }, cookie);
    expect(confirmed.status).toBe(200);
    const flag = await admin.query("select two_factor_enabled from users where email = $1", [address]);
    expect(flag.rows[0]?.two_factor_enabled).toBe(true);

    // The password alone no longer gives a session.
    const signIn = await post("/sign-in/email", { email: address, password: PASSWORD });
    expect(signIn.status).toBe(200);
    expect(signIn.body.twoFactorRedirect).toBe(true);
    expect(cookiesOf(signIn)).not.toMatch(/session_token=[^;]+/);

    // The pending sign-in completes with a backup code (and a code works once).
    const pending = cookiesOf(signIn);
    const withCode = await post("/two-factor/verify-backup-code", { code: backupCodes[0] }, pending);
    expect(withCode.status).toBe(200);
    expect(cookiesOf(withCode)).toMatch(/centrava\.session_token=/);
  });

  it("accepts each code once, also when two requests send it at the same moment", async () => {
    const { address, cookie } = await verifiedUser();
    const enabled = await post("/two-factor/enable", { password: PASSWORD }, cookie);
    const secret = new URL(enabled.body.totpURI as string).searchParams.get("secret") as string;
    const setUpCode = totp(secret);
    expect((await post("/two-factor/verify-totp", { code: setUpCode }, cookie)).status).toBe(200);

    const pending = async () => cookiesOf(await post("/sign-in/email", { email: address, password: PASSWORD }));
    // The code that turned 2FA on cannot sign in as well.
    const reused = await post("/two-factor/verify-totp", { code: setUpCode }, await pending());
    expect(reused.status).toBe(401);
    expect(reused.body.code).toBe("CODE_ALREADY_USED");
    expect(cookiesOf(reused)).not.toMatch(/session_token=[^;]+/);

    const [first, second] = [await pending(), await pending()];
    // Better Auth allows 3 codes per 10 seconds from one address.
    await new Promise((resolve) => setTimeout(resolve, 10_500));
    // The next code is accepted early (clocks differ a little): once, although two sign-ins send it.
    const next = totp(secret, Date.now() + 30_000);
    const results = await Promise.all([
      post("/two-factor/verify-totp", { code: next, trustDevice: true }, first),
      post("/two-factor/verify-totp", { code: next }, second),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    // "Trust this device" is not on offer: 2FA cannot be skipped next time.
    for (const result of results) expect(cookiesOf(result)).not.toMatch(/trust_device/);
  });
});

describe("the log", () => {
  it("records each sign-in with its outcome and the client's address, never with the email or password", async () => {
    const { address, cookie } = await verifiedUser();
    await post("/sign-in/email", { email: address, password: "not the right password" });
    await request(app.getHttpServer())
      .get("/v1/whoami")
      .set({ Cookie: cookie, "Centrava-Environment": "testnet", "X-Forwarded-For": "203.0.113.9" });
    const lines = logs.flatMap((chunk) => chunk.trim().split("\n")).map((line) => JSON.parse(line));
    const attempts = lines.filter((line) => line.event === "auth.password_sign_in");
    expect(attempts.map((line) => line.outcome)).toEqual(["success", "failure"]);
    expect(attempts[0].account).toMatch(/^[0-9a-f]{16}$/);
    expect(attempts[1].account).toBe(attempts[0].account); // tries on one account can be counted
    // No proxy is trusted here, so the address is the connection's, whatever the client claims.
    const whoami = lines.find((line) => line.req?.url === "/v1/whoami");
    expect(whoami.clientIp).toMatch(/127\.0\.0\.1|::1/);
    expect(JSON.stringify(attempts)).not.toContain(address);
    expect(logs.join("")).not.toContain(PASSWORD);
    expect(logs.join("")).not.toContain("not the right password");
  });
});

describe("the database roles", () => {
  it("lets no service role but centrava_auth read the identity tables", async () => {
    const client = new pg.Client({ connectionString: database.urls.app });
    await client.connect();
    try {
      for (const table of ["users", "sessions", "accounts", "verifications", "two_factors"]) {
        await expect(client.query(`select * from ${table} limit 1`)).rejects.toMatchObject({ code: "42501" });
      }
    } finally {
      await client.end();
    }
  });
});

describe("the /v1/auth surface", () => {
  it("answers 404 problem documents for Better Auth endpoints that are not allow-listed", async () => {
    const response = await post("/delete-user", {});
    expect(response.status).toBe(404);
    expect(response.headers["content-type"]).toMatch(/^application\/problem\+json/);
    expect(response.body.code).toBe("route_not_found");
  });

  it("keeps the API's security headers and request IDs", async () => {
    const response = await get("/ok");
    expect(response.status).toBe(200);
    expect(response.headers["x-frame-options"]).toBe("DENY");
    expect(response.headers["centrava-request-id"]).toMatch(/^req_/);
  });

  it("reports the database as ready", async () => {
    const response = await request(app.getHttpServer()).get("/readyz");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "ready", checks: { database: "ok" } });
  });
});
