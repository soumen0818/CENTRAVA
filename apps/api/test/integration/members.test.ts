// Members, invitations and organization settings over HTTP against a real PostgreSQL and the real
// Better Auth (P5-T12): the role rules (owners only for the owner role, at least one owner), fresh
// sign-in, removal taking effect on the next request, invitations from email to acceptance through
// Better Auth (with the inviter check), the audit entries and the two-factor requirement.
import { newUuid, parsePublicId } from "@centrava/core";
import { runMigrations } from "@centrava/db";
import { closePool, startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import { InvitationSchema, MemberSchema } from "@centrava/schemas";
import type { NestExpressApplication } from "@nestjs/platform-express";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp } from "../../src/test-support/app.js";
import { testApiEnv } from "../../src/test-support/env.js";
import { APP_URL, Dashboard, Outbox, type TestUser } from "./support/dashboard.js";

let database: TestDatabase;
let admin: pg.Pool;
let app: NestExpressApplication;
let outbox: Outbox;
let dashboard: Dashboard;

const api = () => request(app.getHttpServer());
const as = (user: TestUser) => Dashboard.headers(user);

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  admin = new pg.Pool({ connectionString: database.urls.superuser, max: 2 });
  outbox = new Outbox();
  app = await createTestApp({
    env: testApiEnv({ DATABASE_URL_APP: database.urls.app, DATABASE_URL_AUTH: database.urls.auth, APP_URL }),
    emailSender: outbox,
  });
  dashboard = new Dashboard(app, outbox, admin);
});

afterAll(async () => {
  await app?.close();
  await closePool(admin);
  await database?.stop();
});

/** An organization with an owner and one member per other role, all freshly signed in. */
async function team() {
  const owner = await dashboard.newUser();
  const orgId = await dashboard.newOrganization(owner);
  const people: Record<"admin" | "developer" | "viewer", TestUser> = {
    admin: await dashboard.newUser(),
    developer: await dashboard.newUser(),
    viewer: await dashboard.newUser(),
  };
  for (const [role, user] of Object.entries(people)) await dashboard.join(user, orgId, role);
  const members = (await api().get("/v1/members?limit=100").set(as(owner))).body.data as {
    id: string;
    email: string;
    role: string;
  }[];
  const memberOf = (user: TestUser) => members.find((member) => member.email === user.email)?.id as string;
  return { owner, orgId, ...people, memberOf };
}

/** Makes every session of `user` look older than the 10-minute fresh sign-in window. */
async function ageSessions(user: TestUser) {
  const client = new pg.Client({ connectionString: database.urls.superuser });
  await client.connect();
  try {
    // The session-cap trigger keeps created_at fixed; skip triggers on this connection only.
    await client.query("set session_replication_role = replica");
    await client.query("update sessions set created_at = now() - interval '11 minutes' where user_id = $1", [user.id]);
  } finally {
    await client.end();
  }
}

async function auditRows(orgId: string, action: string) {
  const { rows } = await admin.query<{
    actor_id: string;
    target_type: string;
    target_id: string;
    environment: string | null;
    request_id: string | null;
    metadata: Record<string, unknown>;
  }>(
    "select actor_id, target_type, target_id, environment, request_id, metadata from audit_logs where org_id = $1 and action = $2 order by id",
    [orgId, action],
  );
  return rows;
}

describe("GET /v1/members", () => {
  it("lists everyone with role and 2FA state, for every role, and hides other organizations", async () => {
    const { owner, viewer, memberOf } = await team();
    const list = await api().get("/v1/members").set(as(viewer));
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(4);
    for (const member of list.body.data) expect(MemberSchema.parse(member)).toEqual(member);
    const ownerRow = list.body.data.find((member: { email: string }) => member.email === owner.email);
    expect(ownerRow).toMatchObject({ object: "member", role: "owner", name: "Test", two_factor_enabled: false });
    expect(ownerRow.user).toMatch(/^usr_/);
    expect((await api().get("/v1/members?role=owner&role=viewer").set(as(viewer))).body.data).toHaveLength(2);
    expect(
      (
        await api()
          .get(`/v1/members/${memberOf(owner)}`)
          .set(as(viewer))
      ).body.email,
    ).toBe(owner.email);

    const page = await api().get("/v1/members?limit=3").set(as(owner));
    expect(page.body.has_more).toBe(true);
    const rest = await api().get(`/v1/members?limit=3&starting_after=${page.body.next_cursor}`).set(as(owner));
    expect(rest.body.data).toHaveLength(1);

    const stranger = await team();
    expect(
      (
        await api()
          .get(`/v1/members/${memberOf(owner)}`)
          .set(as(stranger.owner))
      ).status,
    ).toBe(404);
    expect(
      (
        await api()
          .patch(`/v1/members/${memberOf(owner)}`)
          .set(as(stranger.owner))
          .send({ role: "viewer" })
      ).status,
    ).toBe(404);
  });
});

describe("PATCH /v1/members/{id}", () => {
  it("applies the role rules: owners only for the owner role, one owner always, fresh sign-in", async () => {
    const t = await team();
    const patch = (by: TestUser, target: TestUser, role: string) =>
      api()
        .patch(`/v1/members/${t.memberOf(target)}`)
        .set(as(by))
        .send({ role });

    expect((await patch(t.viewer, t.developer, "admin")).body.code).toBe("permission_denied");
    expect((await patch(t.developer, t.viewer, "admin")).body.code).toBe("permission_denied");
    expect((await patch(t.owner, t.viewer, "superuser")).status).toBe(400);

    const promoted = await patch(t.admin, t.viewer, "operator");
    expect(promoted.status).toBe(200);
    expect(promoted.body).toMatchObject({ role: "operator", email: t.viewer.email });
    // The new role applies to the member's next request: an operator may write exceptions' notes,
    // here simply read members and not invite.
    expect(
      (await api().post("/v1/invitations").set(as(t.viewer)).send({ email: "x@example.test", role: "viewer" })).body
        .code,
    ).toBe("permission_denied");

    // Admins cannot touch the owner role, in either direction, not even for themselves.
    expect((await patch(t.admin, t.admin, "owner")).body.code).toBe("permission_denied");
    expect((await patch(t.admin, t.owner, "admin")).body.code).toBe("permission_denied");

    // The only owner cannot step down until there is another.
    const alone = await patch(t.owner, t.owner, "admin");
    expect(alone.status).toBe(409);
    expect(alone.body.code).toBe("last_owner");
    expect((await patch(t.owner, t.admin, "owner")).body.role).toBe("owner");
    expect((await patch(t.owner, t.owner, "admin")).body.role).toBe("admin");
    expect((await patch(t.admin, t.owner, "owner")).body.role).toBe("owner"); // t.admin is an owner now

    // Same role: nothing to do, nothing audited.
    expect((await patch(t.owner, t.developer, "developer")).status).toBe(200);

    const changes = await auditRows(t.orgId, "member.role_changed");
    expect(changes.map((row) => [row.metadata["from"], row.metadata["to"]])).toEqual([
      ["viewer", "operator"],
      ["admin", "owner"],
      ["owner", "admin"],
      ["admin", "owner"],
    ]);
    expect(changes[0]).toMatchObject({ target_type: "member", environment: null });

    await ageSessions(t.owner);
    const stale = await patch(t.owner, t.developer, "viewer");
    expect(stale.status).toBe(403);
    expect(stale.body.code).toBe("reauthentication_required");
  });
});

describe("DELETE /v1/members/{id}", () => {
  it("removes access on the next request, keeps an owner, and lets people leave", async () => {
    const t = await team();
    const remove = (by: TestUser, target: TestUser) =>
      api()
        .delete(`/v1/members/${t.memberOf(target)}`)
        .set(as(by));

    expect((await remove(t.admin, t.owner)).body.code).toBe("permission_denied");
    expect((await remove(t.owner, t.owner)).body.code).toBe("last_owner");

    const removed = await remove(t.admin, t.viewer);
    expect(removed.status).toBe(200);
    expect(removed.body).toMatchObject({ email: t.viewer.email, role: "viewer" });
    const after = await api().get("/v1/members").set(as(t.viewer));
    expect(after.status).toBe(403);
    expect(after.body.code).toBe("no_active_organization");
    expect((await remove(t.admin, t.viewer)).status).toBe(404);

    // Leaving: an admin removes themselves.
    expect((await remove(t.admin, t.admin)).status).toBe(200);
    expect((await api().get("/v1/members").set(as(t.admin))).status).toBe(403);

    const rows = await auditRows(t.orgId, "member.removed");
    expect(rows.map((row) => [row.metadata["role"], row.metadata["self"]])).toEqual([
      ["viewer", false],
      ["admin", true],
    ]);
  });
});

describe("invitations", () => {
  it("are emailed, accepted through Better Auth, audited, and never duplicated", async () => {
    const t = await team();
    const invitee = await dashboard.newUser();
    const invite = (by: TestUser, email: string, role: string) =>
      api().post("/v1/invitations").set(as(by)).send({ email, role });

    expect((await invite(t.developer, invitee.email, "viewer")).body.code).toBe("permission_denied");
    expect((await invite(t.admin, invitee.email, "owner")).body.code).toBe("permission_denied");
    expect((await invite(t.owner, t.viewer.email.toUpperCase(), "viewer")).body.code).toBe("member_exists");
    expect((await invite(t.owner, "not-an-email", "viewer")).status).toBe(400);

    const created = await invite(t.admin, invitee.email.toUpperCase(), "developer");
    expect(created.status).toBe(201);
    expect(InvitationSchema.parse(created.body)).toEqual(created.body);
    expect(created.body).toMatchObject({
      object: "invitation",
      email: invitee.email,
      role: "developer",
      status: "pending",
    });
    expect((await invite(t.owner, invitee.email, "viewer")).body.code).toBe("invitation_pending");

    // The email: plain, testnet-marked, with a link to the dashboard's invitation page.
    const message = outbox.sent.findLast((sent) => sent.to === invitee.email);
    expect(message?.subject).toBe("[Centrava testnet] You are invited to join Acme");
    expect(message?.text).toContain(
      `${t.admin.email} invited you to join the organization "Acme" on Centrava as developer.`,
    );
    const link = outbox.lastLinkTo(invitee.email);
    expect(link.origin).toBe(new URL(APP_URL).origin);
    expect(link.pathname).toBe(`/invitations/${created.body.id}`);

    const listed = await api().get("/v1/invitations?status=pending").set(as(t.viewer));
    expect(listed.body.data.map((row: { id: string }) => row.id)).toEqual([created.body.id]);

    // The invitee's side, through Better Auth.
    const invitationId = parsePublicId("inv", created.body.id);
    const mine = await api()
      .get("/v1/auth/organization/list-user-invitations")
      .set("Cookie", invitee.cookie)
      .set("Origin", APP_URL);
    expect(mine.status).toBe(200);
    expect(mine.body.map((row: { id: string }) => row.id)).toEqual([invitationId]);
    expect((await dashboard.auth("/organization/accept-invitation", { invitationId }, t.developer.cookie)).status).toBe(
      403,
    ); // not the recipient
    const accepted = await dashboard.auth("/organization/accept-invitation", { invitationId }, invitee.cookie);
    expect(accepted.status).toBe(200);

    // Better Auth made the organization active: the new member can use the API right away.
    const me = await api().get("/v1/members").set(as(invitee));
    expect(me.status).toBe(200);
    expect(me.body.data.find((row: { email: string }) => row.email === invitee.email).role).toBe("developer");
    expect((await api().get(`/v1/invitations?status=accepted`).set(as(t.owner))).body.data).toHaveLength(1);
    expect((await api().post(`/v1/invitations/${created.body.id}/cancel`).set(as(t.owner))).body.code).toBe(
      "invitation_not_pending",
    );

    const [invited] = await auditRows(t.orgId, "member.invited");
    expect(invited).toMatchObject({ target_type: "invitation", metadata: { role: "developer" } });
    const [joined] = await auditRows(t.orgId, "member.joined");
    expect(joined).toMatchObject({
      actor_id: invitee.id,
      target_type: "member",
      environment: null,
      metadata: { role: "developer", invitation: created.body.id },
    });
    expect(joined?.request_id).toEqual(expect.any(String));
  });

  it("can be cancelled, and stop working when the inviter may no longer grant the role", async () => {
    const t = await team();
    const first = await dashboard.newUser();
    const second = await dashboard.newUser();
    const cancelled = await api().post("/v1/invitations").set(as(t.admin)).send({ email: first.email, role: "viewer" });
    const cancel = () => api().post(`/v1/invitations/${cancelled.body.id}/cancel`).set(as(t.admin));
    expect((await cancel()).body.status).toBe("canceled");
    expect((await cancel()).body.status).toBe("canceled");
    expect(await auditRows(t.orgId, "member.invitation_canceled")).toHaveLength(1);
    const refused = await dashboard.auth(
      "/organization/accept-invitation",
      { invitationId: parsePublicId("inv", cancelled.body.id) },
      first.cookie,
    );
    expect(refused.status).toBe(400);

    // The admin invites, then is demoted: the invitation no longer works.
    const pending = await api()
      .post("/v1/invitations")
      .set(as(t.admin))
      .send({ email: second.email, role: "developer" });
    expect(pending.status).toBe(201);
    expect(
      (
        await api()
          .patch(`/v1/members/${t.memberOf(t.admin)}`)
          .set(as(t.owner))
          .send({ role: "viewer" })
      ).status,
    ).toBe(200);
    const blocked = await dashboard.auth(
      "/organization/accept-invitation",
      { invitationId: parsePublicId("inv", pending.body.id) },
      second.cookie,
    );
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe("INVITER_CANNOT_GRANT_ROLE");
    // Nothing changed: the invitation is still pending and the person is not a member.
    expect((await api().get("/v1/invitations?status=pending").set(as(t.owner))).body.data).toHaveLength(1);
    expect((await api().get("/v1/members?limit=100").set(as(t.owner))).body.data).toHaveLength(4);
  });

  it("are limited to 50 open at once, and expired ones neither count nor block a new one", async () => {
    const t = await team();
    const inviter = await admin.query<{ id: string }>("select id from users where email = $1", [t.owner.email]);
    for (let i = 0; i < 49; i++) {
      await admin.query(
        `insert into invitations (id, organization_id, email, role, expires_at, inviter_id, created_at)
         values ($1, $2, $3, 'viewer', now() + interval '1 day', $4, now() - interval '2 days')`,
        [newUuid(), t.orgId, `bulk-${i}@example.test`, inviter.rows[0]?.id],
      );
    }
    await admin.query(
      `insert into invitations (id, organization_id, email, role, expires_at, inviter_id)
       values ($1, $2, 'late@example.test', 'viewer', now() - interval '1 day', $3)`,
      [newUuid(), t.orgId, inviter.rows[0]?.id],
    );
    expect((await api().get("/v1/invitations?status=expired").set(as(t.owner))).body.data).toHaveLength(1);
    const fiftieth = await api()
      .post("/v1/invitations")
      .set(as(t.owner))
      .send({ email: "late@example.test", role: "viewer" });
    expect(fiftieth.status).toBe(201);
    const over = await api()
      .post("/v1/invitations")
      .set(as(t.owner))
      .send({ email: "one-more@example.test", role: "viewer" });
    expect(over.status).toBe(409);
    expect(over.body.code).toBe("invitation_limit_reached");
  });
});

describe("PATCH /v1/organization", () => {
  it("renames, and requires 2FA only when the person setting it has 2FA", async () => {
    const t = await team();
    const patch = (by: TestUser, body: object) => api().patch("/v1/organization").set(as(by)).send(body);

    expect((await patch(t.developer, { name: "Nope" })).body.code).toBe("permission_denied");
    expect((await patch(t.owner, {})).status).toBe(400);
    const renamed = await patch(t.admin, { name: "  Acme Exchange  " });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ object: "organization", name: "Acme Exchange", require_two_factor: false });

    const refused = await patch(t.owner, { require_two_factor: true });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("two_factor_setup_required");

    await admin.query("update users set two_factor_enabled = true where id = $1", [t.owner.id]);
    expect((await patch(t.owner, { require_two_factor: true })).body.require_two_factor).toBe(true);
    // Members without 2FA are now refused until they turn it on.
    expect((await api().get("/v1/members").set(as(t.viewer))).body.code).toBe("two_factor_required");
    expect((await api().get("/v1/members").set(as(t.owner))).status).toBe(200);

    await ageSessions(t.owner);
    expect((await patch(t.owner, { require_two_factor: false })).body.code).toBe("reauthentication_required");
    expect((await patch(t.owner, { name: "Renaming needs no fresh sign-in" })).status).toBe(200);

    const rows = await auditRows(t.orgId, "org.settings_changed");
    expect(rows.map((row) => row.metadata)).toEqual([
      { name: { from: "Acme", to: "Acme Exchange" } },
      { require_two_factor: { from: false, to: true } },
      { name: { from: "Acme Exchange", to: "Renaming needs no fresh sign-in" } },
    ]);
  });
});
