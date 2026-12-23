// The auth tables (P5-T02, migrations 0015–0016): tenant isolation of members and invitations, the
// role checks and the 30-day session cap. Better Auth itself is exercised in apps/api's tests.
import { newUuid } from "@centrava/core";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findApiKeyByPrefix } from "../../src/access.js";
import { runMigrations } from "../../src/migrate.js";
import * as schema from "../../src/schema/index.js";
import { MEMBER_ROLES } from "../../src/schema/index.js";
import { closePool } from "../../src/testing/pools.js";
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
  await closePool(auth);
  await closePool(app);
  await database?.stop();
});

/** Runs `text` as the superuser (test setup the service roles must not be able to do). */
async function asSuperuser(text: string, values: unknown[]): Promise<void> {
  const client = new pg.Client({ connectionString: database.urls.superuser });
  await client.connect();
  try {
    await client.query(text, values);
  } finally {
    await client.end();
  }
}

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

  it("can be written by the API role only where member management needs it (migration 0024)", async () => {
    // Roles, removals, invitation status and new invitations are allowed (members.test.ts); who a
    // member is, which organization a row belongs to, and deleting invitations are not.
    await expect(asTenant(ORG_A, `update members set user_id = '${USER_B}'`)).rejects.toMatchObject({ code: DENIED });
    await expect(asTenant(ORG_A, "update invitations set role = 'owner'")).rejects.toMatchObject({ code: DENIED });
    await expect(asTenant(ORG_A, "delete from invitations")).rejects.toMatchObject({ code: DENIED });
    await expect(asTenant(ORG_A, "update organizations set mainnet_enabled = true")).rejects.toMatchObject({
      code: DENIED,
    });
    await expect(asTenant(ORG_A, "update organizations set slug = 'taken'")).rejects.toMatchObject({ code: DENIED });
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

describe("API key verification (migration 0017)", () => {
  it("lets Better Auth's role find a key by prefix and read only what verification needs", async () => {
    const id = newUuid();
    const prefix = "ck_test_AbCd1234";
    await asSuperuser(
      `insert into api_keys (id, org_id, environment, name, prefix, secret_hash, pepper_version, last4, permissions, created_by)
       values ($1, $2, 'testnet', 'secret name', $3, decode(repeat('ab', 32), 'hex'), 1, 'wxyz', '{org:read}', $4)`,
      [id, ORG_A, prefix, USER_A],
    );
    const row = await findApiKeyByPrefix(drizzle({ client: auth, schema }), prefix);
    expect(row).toMatchObject({
      id,
      orgId: ORG_A,
      environment: "testnet",
      pepperVersion: 1,
      permissions: ["org:read"],
    });
    expect(row?.secretHash).toHaveLength(32);
    expect(await findApiKeyByPrefix(drizzle({ client: auth, schema }), "ck_test_ZZZZZZZZ")).toBeUndefined();

    for (const column of ["name", "created_by", "last4", "*"]) {
      await expect(auth.query(`select ${column} from api_keys`)).rejects.toMatchObject({ code: DENIED });
    }
    await expect(auth.query("update api_keys set revoked_at = now()")).rejects.toMatchObject({ code: DENIED });
    await expect(auth.query("delete from api_keys")).rejects.toMatchObject({ code: DENIED });
  });
});
