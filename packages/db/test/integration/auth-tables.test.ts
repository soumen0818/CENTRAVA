// The auth tables (P5-T02, migrations 0015–0016): tenant isolation of members and invitations, the
// role checks and the 30-day session cap. Better Auth itself is exercised in apps/api's tests.
import { newUuid } from "@centrava/core";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../../src/migrate.js";
import { MEMBER_ROLES } from "../../src/schema/index.js";
import { CHECK, DENIED } from "../support/errors.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";
import { insertOrganization } from "../support/tenants.js";

const ORG_A = newUuid();
const ORG_B = newUuid();
const USER_A = newUuid();
const USER_B = newUuid();

let database: TestDatabase;
let auth: pg.Pool;
let app: pg.Pool;

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  await insertOrganization(database, ORG_A, "org-a");
  await insertOrganization(database, ORG_B, "org-b");
  auth = new pg.Pool({ connectionString: database.urls.auth, max: 2 });
  app = new pg.Pool({ connectionString: database.urls.app, max: 2 });
  // Better Auth's role writes members and invitations for any organization (it bypasses RLS).
  for (const [user, org] of [
    [USER_A, ORG_A],
    [USER_B, ORG_B],
  ] as const) {
    await auth.query("insert into users (id, name, email) values ($1, 'x', $2)", [user, `${user}@example.test`]);
    await auth.query("insert into members (id, organization_id, user_id, role) values ($1, $2, $3, 'owner')", [
      newUuid(),
      org,
      user,
    ]);
    await auth.query(
      `insert into invitations (id, organization_id, email, role, expires_at, inviter_id)
       values ($1, $2, 'new@example.test', 'viewer', now() + interval '2 days', $3)`,
      [newUuid(), org, user],
    );
  }
});

afterAll(async () => {
  await auth?.end();
  await app?.end();
  await database?.stop();
});

/** Runs `text` as centrava_app inside one organization's tenant context. */
async function asTenant<T extends pg.QueryResultRow>(orgId: string, text: string): Promise<T[]> {
  const client = await app.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('app.org_id', $1, true)", [orgId]);
    const { rows } = await client.query<T>(text);
    await client.query("commit");
    return rows;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

describe("members and invitations", () => {
  it("are visible to the API only within the current organization", async () => {
    expect(await asTenant(ORG_A, "select organization_id, user_id, role from members")).toEqual([
      { organization_id: ORG_A, user_id: USER_A, role: "owner" },
    ]);
    expect(await asTenant(ORG_B, "select organization_id from invitations")).toEqual([{ organization_id: ORG_B }]);
  });

  it("cannot be written by the API role (membership changes go through Better Auth)", async () => {
    await expect(asTenant(ORG_A, `update members set role = 'viewer'`)).rejects.toMatchObject({ code: DENIED });
    await expect(asTenant(ORG_A, "delete from invitations")).rejects.toMatchObject({ code: DENIED });
  });

  it("accept only Centrava's roles, one per row", async () => {
    expect(MEMBER_ROLES).toEqual(["owner", "admin", "developer", "operator", "viewer"]);
    for (const role of ["superadmin", "owner,admin", "member"]) {
      await expect(auth.query("update members set role = $1 where user_id = $2", [role, USER_A])).rejects.toMatchObject(
        {
          code: CHECK,
        },
      );
    }
    await expect(
      auth.query("update invitations set status = 'lost' where inviter_id = $1", [USER_A]),
    ).rejects.toMatchObject({ code: CHECK });
  });

  it("cannot be deleted by Better Auth's role, and organizations cannot be deleted at all", async () => {
    await expect(auth.query("delete from members")).rejects.toMatchObject({ code: DENIED });
    await expect(auth.query("delete from organizations")).rejects.toMatchObject({ code: DENIED });
    // Our own settings are changed only through our audited endpoints, not by Better Auth.
    await expect(auth.query("update organizations set mainnet_enabled = true")).rejects.toMatchObject({ code: DENIED });
  });
});

describe("sessions", () => {
  it("are capped at 30 days after creation, even when inserted with a later expiry", async () => {
    const { rows } = await auth.query<{ lifetime_days: number }>(
      `insert into sessions (id, user_id, token, expires_at) values ($1, $2, $3, now() + interval '90 days')
       returning extract(epoch from expires_at - created_at) / 86400 as lifetime_days`,
      [newUuid(), USER_A, `token-${newUuid()}`],
    );
    expect(Number(rows[0]?.lifetime_days)).toBe(30);
  });

  it("keep a shorter expiry unchanged", async () => {
    const { rows } = await auth.query<{ lifetime_days: number }>(
      `insert into sessions (id, user_id, token, expires_at) values ($1, $2, $3, now() + interval '7 days')
       returning round(extract(epoch from expires_at - created_at) / 86400) as lifetime_days`,
      [newUuid(), USER_A, `token-${newUuid()}`],
    );
    expect(Number(rows[0]?.lifetime_days)).toBe(7);
  });
});
