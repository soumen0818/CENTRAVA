// What somebody with a free account, or none, could do to others: find out who has an account, fill
// strangers' mailboxes, use up the server's shared resources, or send text the database cannot store.
import { newUuid } from "@centrava/core";
import { runMigrations } from "@centrava/db";
import { closePool, startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import { MAX_DESTINATIONS, MAX_INVITATIONS_PER_DAY } from "@centrava/schemas";
import type { NestExpressApplication } from "@nestjs/platform-express";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_OWNED_ORGANIZATIONS } from "../../src/auth/better-auth.js";
import type { EmailMessage } from "../../src/auth/email/email-sender.js";
import { createTestApp } from "../../src/test-support/app.js";
import { FakeChainReader } from "../../src/test-support/chain.js";
import { testApiEnv } from "../../src/test-support/env.js";
import { APP_URL, Dashboard, Outbox, PASSWORD, TERMS, type TestUser } from "./support/dashboard.js";

/** A mail server that can be made to stop answering. */
class SlowOutbox extends Outbox {
  answering = true;
  override async send(message: EmailMessage): Promise<void> {
    await super.send(message);
    if (!this.answering) await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
}

const VAULT = "CAXHXY4DXHFJQV7MS2QWCIK5QJGTIGLIKBM44P2RMNFMHP7UXBUOZGMT";

let database: TestDatabase;
let admin: pg.Pool;
let app: NestExpressApplication;
let outbox: SlowOutbox;
let dashboard: Dashboard;
let chain: FakeChainReader;
let owner: TestUser;
let orgId: string;

const api = () => request(app.getHttpServer());
const as = (user: TestUser) => Dashboard.headers(user);

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  admin = new pg.Pool({ connectionString: database.urls.superuser, max: 2 });
  outbox = new SlowOutbox();
  chain = new FakeChainReader();
  app = await createTestApp({
    env: testApiEnv({ DATABASE_URL_APP: database.urls.app, DATABASE_URL_AUTH: database.urls.auth, APP_URL }),
    emailSender: outbox,
    chainReader: chain,
  });
  dashboard = new Dashboard(app, outbox, admin);
  owner = await dashboard.newUser();
  orgId = await dashboard.newOrganization(owner);
});

afterAll(async () => {
  await app?.close();
  await closePool(admin);
  await database?.stop();
});

describe("emails to people who are not signed in", () => {
  const timed = async (path: string, body: object) => {
    const started = performance.now();
    const response = await dashboard.authPatiently(path, body);
    expect(response.status).toBe(200);
    return performance.now() - started;
  };

  it("never make the caller wait, so the time does not tell who has an account", async () => {
    outbox.answering = false;
    try {
      const sent = outbox.sent.length;
      expect(await timed("/request-password-reset", { email: owner.email })).toBeLessThan(1_500);
      expect(outbox.sent).toHaveLength(sent + 1);
      expect(await timed("/request-password-reset", { email: "nobody@example.test" })).toBeLessThan(1_500);
      expect(outbox.sent).toHaveLength(sent + 1);
      // The only wait left is for Better Auth's own limit, so this is measured on one request.
      const started = performance.now();
      const email = `new-${newUuid()}@example.test`;
      let response = await dashboard.auth("/sign-up/email", { email, password: PASSWORD, name: "New", ...TERMS });
      let from = started;
      while (response.status === 429) {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        from = performance.now();
        response = await dashboard.auth("/sign-up/email", { email, password: PASSWORD, name: "New", ...TERMS });
      }
      expect(response.status).toBe(200);
      expect(performance.now() - from).toBeLessThan(2_000);
      expect(outbox.sent.at(-1)?.to).toBe(email);
    } finally {
      outbox.answering = true;
    }
  });
});

describe("limits per person and per organization", () => {
  it("a person can own a few organizations, and be a member of any number", async () => {
    const person = await dashboard.newUser();
    for (let i = 0; i < 12; i += 1) {
      const id = newUuid();
      await admin.query("insert into organizations (id, name, slug) values ($1, 'Other', $2)", [id, `o-${id}`]);
      await admin.query("insert into members (id, organization_id, user_id, role) values ($1, $2, $3, 'viewer')", [
        newUuid(),
        id,
        person.id,
      ]);
    }
    for (let i = 0; i < MAX_OWNED_ORGANIZATIONS; i += 1) await dashboard.newOrganization(person);
    const refused = await dashboard.auth(
      "/organization/create",
      { name: "One more", slug: `more-${newUuid()}` },
      person.cookie,
    );
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe("YOU_HAVE_REACHED_THE_MAXIMUM_NUMBER_OF_ORGANIZATIONS");
  });

  it("an environment has a limit of destinations; archived ones count, because they are still watched", async () => {
    await admin.query(
      `insert into destinations (id, org_id, environment, network, network_epoch, kind, address, label, status, created_by, watch_from_ledger)
       select uuidv7(), $1, 'testnet', 'stellar:local', 1, 'vault_contract',
              'C' || translate(lpad(n::text, 55, 'A'), '0189', 'BCDE'), 'V' || n, 'archived', $2, 5
         from generate_series(1, $3::int) n`,
      [orgId, owner.id, MAX_DESTINATIONS - 1],
    );
    chain.deployVault(VAULT);
    const last = await api().post("/v1/destinations").set(as(owner)).send({ address: VAULT, label: "Last" });
    expect(last.status).toBe(201);
    const other = "CBRJ2NIK6XJEM3C5JOKZ37WSJFXUI5BBLHUTQWAAEQOYFAZSPJ33Y7DP";
    chain.deployVault(other);
    const refused = await api().post("/v1/destinations").set(as(owner)).send({ address: other, label: "Over" });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("destination_limit_reached");
  });

  it("inviting and cancelling again and again does not send unlimited email", async () => {
    await admin.query(
      `insert into invitations (id, organization_id, email, role, status, expires_at, inviter_id)
       select uuidv7(), $1, 'p' || n || '@example.test', 'viewer', 'canceled', now() + interval '7 days', $2
         from generate_series(1, $3::int) n`,
      [orgId, owner.id, MAX_INVITATIONS_PER_DAY - 1],
    );
    const invite = (email: string) => api().post("/v1/invitations").set(as(owner)).send({ email, role: "viewer" });
    expect((await invite("last@example.test")).status).toBe(201);
    const refused = await invite("over@example.test");
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("invitation_limit_reached");
    expect(outbox.sent.some((message) => message.to === "over@example.test")).toBe(false);
  });
});

describe("text the server cannot use", () => {
  it("refuses characters the database cannot store, naming the field", async () => {
    const create = (body: object) =>
      api().post("/v1/customers").set(as(owner)).set("Idempotency-Key", newUuid()).send(body);
    for (const bad of ["a\u0000b", "a\ud800b"]) {
      const name = await create({ external_ref: `r-${newUuid()}`, display_name: bad });
      expect(name.status).toBe(400);
      expect(name.body.errors[0].field).toBe("body.display_name");
      const metadata = await create({ external_ref: `r-${newUuid()}`, metadata: { note: bad } });
      expect(metadata.status).toBe(400);
      expect(metadata.body.errors[0].field).toBe("body.metadata.note");
    }
    expect((await api().get("/v1/customers?external_ref=a%00b").set(as(owner))).status).toBe(400);
    const emoji = await create({ external_ref: `r-${newUuid()}`, display_name: "Zoë 🚀" });
    expect(emoji.status).toBe(201);
  });

  it("keeps names of organizations and people short and on one line", async () => {
    const org = (body: object) => dashboard.auth("/organization/create", body, owner.cookie);
    const slug = () => `n-${newUuid()}`;
    for (const name of ["x".repeat(101), "a\nb", "   "]) {
      const refused = await org({ name, slug: slug() });
      expect([refused.status, refused.body.code]).toEqual([400, "INVALID_NAME"]);
    }
    expect((await org({ name: "Ok", slug: slug(), metadata: { a: 1 } })).status).toBe(400);
    expect((await org({ name: "Ok", slug: slug(), logo: "https://x.example/a.png" })).status).toBe(400);
    for (const body of [{ name: "x".repeat(101) }, { name: "a\u0000b" }, { image: "https://x.example/a.png" }]) {
      expect((await dashboard.auth("/update-user", body, owner.cookie)).status).toBe(400);
    }
    expect((await dashboard.auth("/update-user", { name: "Dana Lee" }, owner.cookie)).status).toBe(200);
  });
});
