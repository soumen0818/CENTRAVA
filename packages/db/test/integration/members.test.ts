// Member management at the database level (P5-T12, migrations 0023–0024): the member list through
// `organization_members()`, the last-owner trigger (also under concurrency and for Better Auth's
// role), invitations (one pending per address) and the organization settings the API may change.
import { newUuid } from "@centrava/core";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cancelExpiredInvitations,
  cancelInvitation,
  countOpenInvitations,
  countOwners,
  deleteMember,
  findMember,
  findMemberByEmail,
  insertInvitation,
  isLastOwnerViolation,
  listInvitations,
  listMembers,
  lockOrganizationMembers,
  setMemberRole,
  updateOrganizationSettings,
} from "../../src/members.js";
import { runMigrations } from "../../src/migrate.js";
import { type AppDatabase, createAppDatabase, type TenantPrincipal } from "../../src/tenant.js";
import { closePool } from "../../src/testing/pools.js";
import { DENIED } from "../support/errors.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";
import { insertOrganization } from "../support/tenants.js";

const ORG_A = newUuid();
const ORG_B = newUuid();
const A: TenantPrincipal = { orgId: ORG_A, environment: "testnet" };
const B: TenantPrincipal = { orgId: ORG_B, environment: "testnet" };

let database: TestDatabase;
let auth: pg.Pool;
let app: AppDatabase;

async function addMember(orgId: string, role: string, email = `${newUuid()}@example.test`) {
  const userId = newUuid();
  const memberId = newUuid();
  await auth.query("insert into users (id, name, email, two_factor_enabled) values ($1, $2, $3, $4)", [
    userId,
    `Person ${role}`,
    email,
    role === "owner",
  ]);
  await auth.query("insert into members (id, organization_id, user_id, role) values ($1, $2, $3, $4)", [
    memberId,
    orgId,
    userId,
    role,
  ]);
  return { userId, memberId, email };
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  await insertOrganization(database, ORG_A, "org-a");
  await insertOrganization(database, ORG_B, "org-b");
  auth = new pg.Pool({ connectionString: database.urls.auth, max: 4 });
  app = createAppDatabase({ url: database.urls.app, applicationName: "test-api", max: 4 });
});

afterAll(async () => {
  await closePool(auth);
  await app?.close();
  await database?.stop();
});

describe("organization_members()", () => {
  it("lists the tenant's members with name, email and 2FA state, never another tenant's", async () => {
    const owner = await addMember(ORG_A, "owner", "Owner@Example.test");
    const viewer = await addMember(ORG_A, "viewer");
    await addMember(ORG_B, "owner");

    const page = await app.tenantTx(A, (tx) => listMembers(tx, { limit: 10 }));
    expect(page.hasMore).toBe(false);
    expect(page.members.map((member) => member.id)).toEqual([viewer.memberId, owner.memberId]);
    expect(page.members[1]).toMatchObject({
      userId: owner.userId,
      role: "owner",
      email: "Owner@Example.test",
      name: "Person owner",
      twoFactorEnabled: true,
    });
    expect(page.members[1]?.createdAt).toBeInstanceOf(Date);

    const first = await app.tenantTx(A, (tx) => listMembers(tx, { limit: 1 }));
    expect(first).toMatchObject({ hasMore: true, members: [{ id: viewer.memberId }] });
    const second = await app.tenantTx(A, (tx) => listMembers(tx, { limit: 1, startingAfter: viewer.memberId }));
    expect(second).toMatchObject({ hasMore: false, members: [{ id: owner.memberId }] });
    const owners = await app.tenantTx(A, (tx) => listMembers(tx, { limit: 10, roles: ["owner"] }));
    expect(owners.members.map((member) => member.id)).toEqual([owner.memberId]);

    expect(await app.tenantTx(B, (tx) => findMember(tx, owner.memberId))).toBeUndefined();
    expect(await app.tenantTx(A, (tx) => findMemberByEmail(tx, "owner@EXAMPLE.test"))).toMatchObject({
      id: owner.memberId,
    });
    expect(await app.tenantTx(B, (tx) => findMemberByEmail(tx, "owner@example.test"))).toBeUndefined();
  });

  it("refuses to run without a tenant context, and the API role still cannot read users", async () => {
    const client = new pg.Client({ connectionString: database.urls.app });
    await client.connect();
    try {
      await expect(client.query("select * from public.organization_members()")).rejects.toThrow(
        /tenant context is not set/,
      );
      await expect(client.query("select email from users")).rejects.toMatchObject({ code: DENIED });
    } finally {
      await client.end();
    }
  });
});

describe("the last-owner rule", () => {
  it("refuses to demote or remove the only owner, and allows it once another owner exists", async () => {
    const org = newUuid();
    await insertOrganization(database, org, `org-${org}`);
    const tenant: TenantPrincipal = { orgId: org, environment: "testnet" };
    const first = await addMember(org, "owner");
    const admin = await addMember(org, "admin");

    for (const change of [
      () => app.tenantTx(tenant, (tx) => setMemberRole(tx, first.memberId, "admin")),
      () => app.tenantTx(tenant, (tx) => deleteMember(tx, first.memberId)),
    ]) {
      const error = await change().catch((caught: unknown) => caught);
      expect(isLastOwnerViolation(error)).toBe(true);
    }
    // Better Auth's role is held to the same rule.
    await expect(
      auth.query("update members set role = 'viewer' where id = $1", [first.memberId]),
    ).rejects.toMatchObject({ constraint: "members_last_owner" });

    // Ownership transfer: promote first, then demote. Non-owner changes are not checked at all.
    expect(await app.tenantTx(tenant, (tx) => setMemberRole(tx, admin.memberId, "owner"))).toBe(true);
    expect(await app.tenantTx(tenant, (tx) => countOwners(tx))).toBe(2);
    expect(await app.tenantTx(tenant, (tx) => setMemberRole(tx, first.memberId, "viewer"))).toBe(true);
    expect(await app.tenantTx(tenant, (tx) => deleteMember(tx, first.memberId))).toBe(true);
    expect(await app.tenantTx(tenant, (tx) => countOwners(tx))).toBe(1);
    expect(isLastOwnerViolation(new Error("other"))).toBe(false);
  });

  it("holds when two owners are demoted at the same moment: one of the two changes fails", async () => {
    const org = newUuid();
    await insertOrganization(database, org, `org-${org}`);
    const tenant: TenantPrincipal = { orgId: org, environment: "testnet" };
    const one = await addMember(org, "owner");
    const two = await addMember(org, "owner");

    const demote = (memberId: string) =>
      app.tenantTx(tenant, async (tx) => {
        await lockOrganizationMembers(tx, org);
        await setMemberRole(tx, memberId, "admin");
      });
    const results = await Promise.allSettled([demote(one.memberId), demote(two.memberId)]);
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    const failed = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(isLastOwnerViolation(failed.reason)).toBe(true);
    expect(await app.tenantTx(tenant, (tx) => countOwners(tx))).toBe(1);
  });

  it("holds even without the API's own lock (the trigger takes it)", async () => {
    const org = newUuid();
    await insertOrganization(database, org, `org-${org}`);
    const tenant: TenantPrincipal = { orgId: org, environment: "testnet" };
    const one = await addMember(org, "owner");
    const two = await addMember(org, "owner");
    const results = await Promise.allSettled([
      app.tenantTx(tenant, (tx) => deleteMember(tx, one.memberId)),
      app.tenantTx(tenant, (tx) => deleteMember(tx, two.memberId)),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(await app.tenantTx(tenant, (tx) => countOwners(tx))).toBe(1);
  });
});

describe("invitations", () => {
  it("allow one pending invitation per address, cancel expired ones, and stay in their tenant", async () => {
    const inviter = await addMember(ORG_A, "admin");
    const invite = (email: string, expiresAt = new Date(Date.now() + 86_400_000)) =>
      app.tenantTx(A, (tx) =>
        insertInvitation(tx, {
          id: newUuid(),
          orgId: ORG_A,
          email,
          role: "viewer",
          expiresAt,
          inviterId: inviter.userId,
        }),
      );
    const before = await app.tenantTx(A, (tx) => countOpenInvitations(tx, new Date()));
    const first = await invite("dana@example.test");
    expect(first).toMatchObject({ email: "dana@example.test", role: "viewer", status: "pending" });
    expect(await invite("dana@example.test")).toBeUndefined();
    expect(await app.tenantTx(A, (tx) => countOpenInvitations(tx, new Date()))).toBe(before + 1);

    // Mixed case is refused by the check: emails are stored lower-case.
    await expect(invite("Dana2@example.test")).rejects.toMatchObject({ cause: { code: "23514" } });

    // Another organization may invite the same person.
    const other = await addMember(ORG_B, "owner");
    const theirs = await app.tenantTx(B, (tx) =>
      insertInvitation(tx, {
        id: newUuid(),
        orgId: ORG_B,
        email: "dana@example.test",
        role: "admin",
        expiresAt: new Date(Date.now() + 86_400_000),
        inviterId: other.userId,
      }),
    );
    expect(theirs).toBeDefined();
    await expect(
      app.tenantTx(A, (tx) =>
        insertInvitation(tx, {
          id: newUuid(),
          orgId: ORG_B,
          email: "erin@example.test",
          role: "admin",
          expiresAt: new Date(Date.now() + 86_400_000),
          inviterId: inviter.userId,
        }),
      ),
    ).rejects.toMatchObject({ cause: { code: DENIED } });
    expect(await app.tenantTx(A, (tx) => cancelInvitation(tx, theirs?.id ?? ""))).toBeUndefined();

    // An expired invitation blocks nobody once cancelled.
    const stale = await invite("finn@example.test", new Date(Date.now() - 1000));
    expect(stale).toBeDefined();
    expect(await app.tenantTx(A, (tx) => cancelExpiredInvitations(tx, "finn@example.test", new Date()))).toBe(1);
    expect(await invite("finn@example.test")).toBeDefined();

    expect(await app.tenantTx(A, (tx) => cancelInvitation(tx, first?.id ?? ""))).toMatchObject({ status: "canceled" });
    expect(await app.tenantTx(A, (tx) => cancelInvitation(tx, first?.id ?? ""))).toBeUndefined();
    const canceled = await app.tenantTx(A, (tx) =>
      listInvitations(tx, { limit: 50, statuses: ["canceled"], now: new Date() }),
    );
    expect(canceled.invitations.map((invitation) => invitation.email).sort()).toEqual([
      "dana@example.test",
      "finn@example.test",
    ]);
    const expired = await invite("gail@example.test", new Date(Date.now() - 1000));
    const byStatus = async (status: "pending" | "expired") =>
      (
        await app.tenantTx(A, (tx) => listInvitations(tx, { limit: 50, statuses: [status], now: new Date() }))
      ).invitations.map((invitation) => invitation.email);
    expect(await byStatus("expired")).toEqual(["gail@example.test"]);
    expect(await byStatus("pending")).not.toContain("gail@example.test");
    expect(await byStatus("pending")).toContain("finn@example.test");
    expect(expired).toBeDefined();
  });
});

describe("organization settings", () => {
  it("change only the name and the 2FA requirement of the tenant's own organization", async () => {
    await app.tenantTx(A, (tx) => updateOrganizationSettings(tx, ORG_A, { name: "Acme", require2fa: true }));
    await app.tenantTx(A, (tx) => updateOrganizationSettings(tx, ORG_B, { name: "Hijacked" }));
    await app.tenantTx(A, (tx) => updateOrganizationSettings(tx, ORG_A, {}));
    const { rows } = await auth.query<{ id: string; name: string; require_2fa: boolean }>(
      "select id, name, require_2fa from organizations where id = any($1) order by slug",
      [[ORG_A, ORG_B]],
    );
    expect(rows).toEqual([
      { id: ORG_A, name: "Acme", require_2fa: true },
      { id: ORG_B, name: expect.not.stringMatching("Hijacked"), require_2fa: false },
    ]);
  });
});
