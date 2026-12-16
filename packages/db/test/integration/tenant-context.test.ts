// Row-level security with tenantTx: the acceptance test of P2-T02 ("queries without context fail
// closed"). A probe table uses exactly the policy pattern every tenant table will use (P2-T03+).
import { isDomainError } from "@centrava/core";
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../../src/migrate.js";
import {
  type AppDatabase,
  createAppDatabase,
  createSystemDatabase,
  type Environment,
  type SystemDatabase,
  type TenantPrincipal,
  type Tx,
} from "../../src/tenant.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";

const ORG_A = "0193f2a0-0000-7000-8000-00000000000a";
const ORG_B = "0193f2a0-0000-7000-8000-00000000000b";
const A_TESTNET: TenantPrincipal = { orgId: ORG_A, environment: "testnet" };
const A_MAINNET: TenantPrincipal = { orgId: ORG_A, environment: "mainnet" };
const B_TESTNET: TenantPrincipal = { orgId: ORG_B, environment: "testnet" };

let database: TestDatabase;
let app: AppDatabase;
let system: SystemDatabase;

async function withClient<T>(url: string, fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function notes(tx: Tx): Promise<string[]> {
  const result = await tx.execute<{ note: string }>(sql`select note from rls_probe order by note`);
  return result.rows.map((row) => row.note);
}

/**
 * Asserts the PostgreSQL error behind a failed Drizzle query. Drizzle wraps it in an error whose
 * message contains the SQL and its parameters, so we look at `cause` (the pg error) instead.
 */
async function expectPgError(promise: Promise<unknown>, code: string, message: RegExp): Promise<void> {
  let error: unknown;
  try {
    await promise;
  } catch (caught) {
    error = caught;
  }
  const cause = (error as { cause?: { code?: string; message?: string } } | undefined)?.cause;
  expect(cause?.code).toBe(code);
  expect(cause?.message).toMatch(message);
}

function insert(tx: Tx, orgId: string, environment: Environment, note: string) {
  return tx.execute(sql`insert into rls_probe (org_id, environment, note) values (${orgId}, ${environment}, ${note})`);
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  await withClient(database.urls.owner, async (owner) => {
    await owner.query(`
      create table rls_probe (
        id bigint generated always as identity primary key,
        org_id uuid not null,
        environment environment not null,
        note text not null
      );
      alter table rls_probe enable row level security;
      alter table rls_probe force row level security;
      create policy tenant_isolation on rls_probe
        using (org_id = app_current_org_id() and environment = app_current_environment())
        with check (org_id = app_current_org_id() and environment = app_current_environment());
      grant select, insert, update, delete on rls_probe to centrava_app, centrava_system;
    `);
  });
  app = createAppDatabase({ url: database.urls.app, applicationName: "test-api", max: 3 });
  system = createSystemDatabase({ url: database.urls.system, applicationName: "test-worker" });
  await system.systemTx(async (tx) => {
    await insert(tx, ORG_A, "testnet", "a-testnet");
    await insert(tx, ORG_A, "mainnet", "a-mainnet");
    await insert(tx, ORG_B, "testnet", "b-testnet");
  });
});

afterAll(async () => {
  await app?.close();
  await system?.close();
  await database?.stop();
});

describe("without tenant context, queries fail closed", () => {
  it("rejects reads and writes on a connection that never set the context", async () => {
    await withClient(database.urls.app, async (client) => {
      await expect(client.query("select * from rls_probe")).rejects.toThrow(/tenant context is not set/);
      await expect(
        client.query("insert into rls_probe (org_id, environment, note) values ($1, 'testnet', 'x')", [ORG_A]),
      ).rejects.toThrow(/tenant context is not set/);
    });
  });

  it("rejects queries after a tenant transaction ended on the same connection (pool reuse)", async () => {
    await withClient(database.urls.app, async (client) => {
      await client.query("begin");
      await client.query("select set_config('app.org_id', $1, true), set_config('app.environment', 'testnet', true)", [
        ORG_A,
      ]);
      expect((await client.query("select note from rls_probe")).rows).toEqual([{ note: "a-testnet" }]);
      await client.query("commit");
      // After COMMIT the settings exist but are empty: the policy must still refuse.
      await expect(client.query("select * from rls_probe")).rejects.toThrow(/tenant context is not set/);
    });
  });

  it("even the table owner is subject to the policy (FORCE ROW LEVEL SECURITY)", async () => {
    await withClient(database.urls.owner, async (client) => {
      await expect(client.query("select * from rls_probe")).rejects.toThrow(/tenant context is not set/);
    });
  });

  it("an invalid context value is an error, not a match", async () => {
    await withClient(database.urls.app, async (client) => {
      await client.query("begin");
      await client.query(
        "select set_config('app.org_id', 'not-a-uuid', true), set_config('app.environment', 'testnet', true)",
      );
      await expect(client.query("select * from rls_probe")).rejects.toThrow(/invalid input syntax for type uuid/);
      await client.query("rollback");
    });
  });
});

describe("tenantTx", () => {
  it("shows only the principal's organization and environment", async () => {
    expect(await app.tenantTx(A_TESTNET, notes)).toEqual(["a-testnet"]);
    expect(await app.tenantTx(A_MAINNET, notes)).toEqual(["a-mainnet"]);
    expect(await app.tenantTx(B_TESTNET, notes)).toEqual(["b-testnet"]);
  });

  it("refuses to write rows for another organization or environment", async () => {
    // 42501 = insufficient_privilege: "new row violates row-level security policy".
    const rls = /violates row-level security policy/;
    await expectPgError(
      app.tenantTx(A_TESTNET, (tx) => insert(tx, ORG_B, "testnet", "x")),
      "42501",
      rls,
    );
    await expectPgError(
      app.tenantTx(A_TESTNET, (tx) => insert(tx, ORG_A, "mainnet", "x")),
      "42501",
      rls,
    );
    await expectPgError(
      app.tenantTx(A_TESTNET, (tx) => tx.execute(sql`update rls_probe set org_id = ${ORG_B}`)),
      "42501",
      rls,
    );
  });

  it("cannot update or delete another tenant's rows (they are invisible)", async () => {
    const updated = await app.tenantTx(A_TESTNET, (tx) =>
      tx.execute(sql`update rls_probe set note = 'hacked' where note = 'b-testnet'`),
    );
    const deleted = await app.tenantTx(A_TESTNET, (tx) =>
      tx.execute(sql`delete from rls_probe where note = 'b-testnet'`),
    );
    expect([updated.rowCount, deleted.rowCount]).toEqual([0, 0]);
    expect(await app.tenantTx(B_TESTNET, notes)).toEqual(["b-testnet"]);
  });

  it("rolls back everything when the callback throws", async () => {
    await expect(
      app.tenantTx(A_TESTNET, async (tx) => {
        await insert(tx, ORG_A, "testnet", "a-rolled-back");
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await app.tenantTx(A_TESTNET, notes)).toEqual(["a-testnet"]);
  });

  it("never leaks context between concurrent transactions sharing a small pool", async () => {
    const principals = Array.from(
      { length: 30 },
      (_, i) => [A_TESTNET, A_MAINNET, B_TESTNET][i % 3] as TenantPrincipal,
    );
    const results = await Promise.all(
      principals.map((principal) =>
        app.tenantTx(principal, async (tx) => {
          await tx.execute(sql`select pg_sleep(0.01)`);
          return notes(tx);
        }),
      ),
    );
    results.forEach((result, i) => {
      const expected = { 0: ["a-testnet"], 1: ["a-mainnet"], 2: ["b-testnet"] }[i % 3];
      expect(result).toEqual(expected);
    });
  });

  it("validates the principal before touching the database", async () => {
    for (const principal of [
      { orgId: "", environment: "testnet" },
      { orgId: "not-a-uuid", environment: "testnet" },
      { orgId: ORG_A, environment: "staging" },
    ]) {
      let error: unknown;
      try {
        await app.tenantTx(principal as TenantPrincipal, notes);
      } catch (caught) {
        error = caught;
      }
      expect(isDomainError(error, "invariant_violation")).toBe(true);
    }
  });

  it("the app role cannot switch row-level security off", async () => {
    await withClient(database.urls.app, async (client) => {
      await expect(client.query("alter table rls_probe disable row level security")).rejects.toThrow(/must be owner/);
    });
  });
});

describe("systemTx", () => {
  it("sees every tenant's rows (centrava_system has BYPASSRLS)", async () => {
    expect(await system.systemTx(notes)).toEqual(["a-mainnet", "a-testnet", "b-testnet"]);
  });
});

describe("ping", () => {
  it("works without tenant context", async () => {
    await expect(app.ping()).resolves.toBeUndefined();
    await expect(system.ping()).resolves.toBeUndefined();
  });
});
