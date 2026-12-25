// Test helpers that act like the dashboard: sign up, verify and sign in through Better Auth, and
// call the API with the session cookie.
import { newUuid } from "@centrava/core";
import { ACCEPTED_TERMS_FIELD, LEGAL_VERSION } from "@centrava/schemas";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type pg from "pg";
import request from "supertest";
import { expect } from "vitest";
import type { EmailMessage, EmailSender } from "../../../src/auth/email/email-sender.js";

export const APP_URL = "http://localhost:3000";
export const PASSWORD = "correct horse battery staple";
/** The part of a sign-up that accepts the terms. */
export const TERMS = { [ACCEPTED_TERMS_FIELD]: LEGAL_VERSION };

export interface TestUser {
  id: string;
  email: string;
  cookie: string;
}

/** Collects outgoing email. */
export class Outbox implements EmailSender {
  readonly sent: EmailMessage[] = [];

  async send(message: EmailMessage): Promise<void> {
    this.sent.push(message);
  }

  lastLinkTo(to: string): URL {
    const text = this.sent.findLast((m) => m.to === to)?.text ?? "";
    const link = text.match(/https?:\/\/\S+/)?.[0];
    if (link === undefined) throw new Error(`no email with a link to ${to}`);
    return new URL(link);
  }
}

export function cookiesOf(response: request.Response): string {
  const setCookie = response.headers["set-cookie"] as unknown as string[] | undefined;
  return (setCookie ?? []).map((c) => c.split(";")[0]).join("; ");
}

export class Dashboard {
  constructor(
    private readonly app: NestExpressApplication,
    private readonly outbox: Outbox,
    private readonly admin: pg.Pool,
  ) {}

  /** A Better Auth call from the dashboard's origin. */
  auth(path: string, body: object, cookie?: string) {
    const req = request(this.app.getHttpServer()).post(`/v1/auth${path}`).set("Origin", APP_URL).send(body);
    return cookie === undefined ? req : req.set("Cookie", cookie);
  }

  /**
   * Like `auth`, but waits out Better Auth's own limits (sign-up and sign-in: 3 per 10 s per
   * address), for tests that need many accounts or sessions.
   */
  async authPatiently(path: string, body: object, cookie?: string) {
    let response = await this.auth(path, body, cookie);
    for (let attempt = 0; response.status === 429 && attempt < 15; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      response = await this.auth(path, body, cookie);
    }
    return response;
  }

  /** Signs up, verifies and signs in a new user (Better Auth allows 3 sign-ups per 10 s). */
  async newUser(): Promise<TestUser> {
    const email = `user-${newUuid()}@example.test`;
    expect(
      (await this.authPatiently("/sign-up/email", { email, password: PASSWORD, name: "Test", ...TERMS })).status,
    ).toBe(200);
    const link = this.outbox.lastLinkTo(email);
    expect([200, 302]).toContain((await request(this.app.getHttpServer()).get(link.pathname + link.search)).status);
    const signIn = await this.authPatiently("/sign-in/email", { email, password: PASSWORD });
    expect(signIn.status).toBe(200);
    const { rows } = await this.admin.query<{ id: string }>("select id from users where email = $1", [email]);
    return { id: rows[0]?.id as string, email, cookie: cookiesOf(signIn) };
  }

  /** Creates an organization owned by `user` (it becomes the session's active organization). */
  async newOrganization(user: TestUser): Promise<string> {
    const created = await this.auth("/organization/create", { name: "Acme", slug: `acme-${newUuid()}` }, user.cookie);
    expect(created.status).toBe(200);
    return created.body.id as string;
  }

  /** Adds `user` to the organization with `role` and makes it the session's active organization. */
  async join(user: TestUser, orgId: string, role: string): Promise<void> {
    await this.admin.query("insert into members (id, organization_id, user_id, role) values ($1, $2, $3, $4)", [
      newUuid(),
      orgId,
      user.id,
      role,
    ]);
    expect((await this.auth("/organization/set-active", { organizationId: orgId }, user.cookie)).status).toBe(200);
  }

  /** Headers of a dashboard request: session cookie, environment and the dashboard's origin. */
  static headers(user: TestUser, environment = "testnet"): Record<string, string> {
    return { Cookie: user.cookie, "Centrava-Environment": environment, Origin: APP_URL };
  }
}
