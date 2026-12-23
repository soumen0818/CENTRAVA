import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MIGRATIONS_FOLDER, MigrationError, runMigrations } from "../../src/migrate.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";

let database: TestDatabase;
const total = readdirSync(MIGRATIONS_FOLDER).filter((name) => name.endsWith(".sql")).length;

async function query<T extends pg.QueryResultRow>(url: string, text: string): Promise<T[]> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query<T>(text)).rows;
  } finally {
    await client.end();
  }
}

/** A copy of the migrations folder that a test may change. */
function copyOfMigrations(): string {
  const folder = mkdtempSync(join(tmpdir(), "centrava-migrations-"));
  cpSync(MIGRATIONS_FOLDER, folder, { recursive: true });
  return folder;
}

beforeAll(async () => {
  database = await startTestDatabase();
});

afterAll(async () => {
  await database?.stop();
});

describe("runMigrations", () => {
  it("applies every migration to a fresh database as the (non-superuser) owner role", async () => {
    expect(await runMigrations(database.urls.owner)).toEqual({ applied: total, total });
  });

  it("is idempotent: a second run applies nothing", async () => {
    expect(await runMigrations(database.urls.owner)).toEqual({ applied: 0, total });
  });

  it("serialises concurrent runs with an advisory lock", async () => {
    const results = await Promise.all([1, 2, 3].map(() => runMigrations(database.urls.owner)));
    expect(results.every((result) => result.total === total && result.applied === 0)).toBe(true);
  });

  it("refuses to run when an applied migration file was changed", async () => {
    const folder = copyOfMigrations();
    try {
      const first = readdirSync(folder).find((name) => name.endsWith(".sql"));
      if (first === undefined) throw new Error("no migration files");
      writeFileSync(join(folder, first), "-- edited after it was applied\n", { flag: "a" });
      await expect(runMigrations(database.urls.owner, folder)).rejects.toBeInstanceOf(MigrationError);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("refuses to run when the database is ahead of the code", async () => {
    const folder = copyOfMigrations();
    try {
      const journalPath = join(folder, "meta", "_journal.json");
      const journal = JSON.parse((await import("node:fs")).readFileSync(journalPath, "utf8")) as {
        entries: { tag: string }[];
      };
      const last = journal.entries.pop();
      if (last === undefined) throw new Error("empty journal");
      writeFileSync(journalPath, JSON.stringify(journal));
      rmSync(join(folder, `${last.tag}.sql`));
      await expect(runMigrations(database.urls.owner, folder)).rejects.toThrow(/do not match/);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("database roles", () => {
  it("have the documented attributes", async () => {
    const roles = await query<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean; rolcanlogin: boolean }>(
      database.urls.superuser,
      "select rolname, rolsuper, rolbypassrls, rolcanlogin from pg_roles where rolname like 'centrava\\_%' order by rolname",
    );
    expect(roles).toEqual([
      { rolname: "centrava_app", rolsuper: false, rolbypassrls: false, rolcanlogin: true },
      { rolname: "centrava_auth", rolsuper: false, rolbypassrls: true, rolcanlogin: true },
      { rolname: "centrava_owner", rolsuper: false, rolbypassrls: false, rolcanlogin: true },
      { rolname: "centrava_readonly", rolsuper: false, rolbypassrls: false, rolcanlogin: false },
      { rolname: "centrava_system", rolsuper: false, rolbypassrls: true, rolcanlogin: true },
    ]);
  });

  it("the app role cannot create objects, read migration bookkeeping, or become another role", async () => {
    await expect(query(database.urls.app, "create table sneaky (id int)")).rejects.toThrow(/permission denied/);
    await expect(query(database.urls.app, "select * from drizzle.__drizzle_migrations")).rejects.toThrow(
      /permission denied/,
    );
    await expect(query(database.urls.app, "set role centrava_owner")).rejects.toThrow(/permission denied/);
    await expect(query(database.urls.app, "set role centrava_system")).rejects.toThrow(/permission denied/);
  });

  it("the system role cannot create objects either", async () => {
    await expect(query(database.urls.system, "create table sneaky (id int)")).rejects.toThrow(/permission denied/);
  });

  it("the auth role reaches only the identity tables and API key verification, and cannot create objects or become another role", async () => {
    await expect(query(database.urls.auth, "create table sneaky (id int)")).rejects.toThrow(/permission denied/);
    await expect(query(database.urls.auth, "set role centrava_owner")).rejects.toThrow(/permission denied/);
    const tables = await query<{ relname: string }>(
      database.urls.superuser,
      `select c.relname from pg_class c
       where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
         and (has_table_privilege('centrava_auth', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
           or has_any_column_privilege('centrava_auth', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES'))
       order by c.relname`,
    );
    expect(tables.map((t) => t.relname)).toEqual([
      "accounts",
      "api_keys",
      "invitations",
      "members",
      "organizations",
      "sessions",
      "two_factors",
      "users",
      "verifications",
    ]);
  });
});
