// Applies migrations safely. Drizzle's migrator alone (drizzle-orm 0.45.4, verification log V29)
// picks pending migrations by timestamp only, never checks applied files for changes, and does
// not stop two deploys from migrating at once. This runner adds the missing guarantees.
import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

export const MIGRATIONS_FOLDER = fileURLToPath(new URL("../migrations", import.meta.url));
const MIGRATIONS_SCHEMA = "drizzle";
const MIGRATIONS_TABLE = "__drizzle_migrations";

export class MigrationError extends Error {
  override readonly name = "MigrationError";
}

export interface MigrationResult {
  /** Migrations applied by this run. */
  applied: number;
  /** Migrations in the folder (all are applied after a successful run). */
  total: number;
}

/** Fails when the migration files cannot be applied in a safe, deterministic order. */
export function checkMigrationFolder(migrationsFolder = MIGRATIONS_FOLDER): void {
  const files = readMigrationFiles({ migrationsFolder });
  for (let i = 1; i < files.length; i++) {
    const previous = files[i - 1];
    const current = files[i];
    if (previous !== undefined && current !== undefined && current.folderMillis <= previous.folderMillis) {
      throw new MigrationError(
        `migration #${i} is not newer than migration #${i - 1}: regenerate it so timestamps increase`,
      );
    }
  }
}

async function appliedHashes(client: pg.Client): Promise<string[]> {
  const exists = await client.query<{ exists: boolean }>("select to_regclass($1) is not null as exists", [
    `${MIGRATIONS_SCHEMA}.${MIGRATIONS_TABLE}`,
  ]);
  if (exists.rows[0]?.exists !== true) return [];
  const rows = await client.query<{ hash: string }>(
    `select hash from "${MIGRATIONS_SCHEMA}"."${MIGRATIONS_TABLE}" order by created_at, id`,
  );
  return rows.rows.map((row) => row.hash);
}

/**
 * Applies every pending migration in one transaction, as the owner role. Holds a database-wide
 * advisory lock so concurrent runs wait for each other, then checks that the database records
 * exactly the migration files in this folder, unchanged and in order.
 */
export async function runMigrations(url: string, migrationsFolder = MIGRATIONS_FOLDER): Promise<MigrationResult> {
  checkMigrationFolder(migrationsFolder);
  const files = readMigrationFiles({ migrationsFolder });
  const client = new pg.Client({ connectionString: url, application_name: "centrava-migrate" });
  await client.connect();
  try {
    await client.query("select pg_advisory_lock(hashtext('centrava:migrations'))");
    const before = await appliedHashes(client);
    const expectedBefore = files.slice(0, before.length).map((file) => file.hash);
    if (before.length > files.length || before.some((hash, i) => hash !== expectedBefore[i])) {
      throw new MigrationError(
        "the database's applied migrations do not match the migration files (a file was changed, removed or reordered, or this code is older than the database)",
      );
    }
    await migrate(drizzle({ client }), {
      migrationsFolder,
      migrationsSchema: MIGRATIONS_SCHEMA,
      migrationsTable: MIGRATIONS_TABLE,
    });
    const after = await appliedHashes(client);
    if (after.length !== files.length || after.some((hash, i) => hash !== files[i]?.hash)) {
      throw new MigrationError("migrations did not all apply: the database does not record every migration file");
    }
    return { applied: after.length - before.length, total: files.length };
  } finally {
    await client.query("select pg_advisory_unlock(hashtext('centrava:migrations'))").catch(() => undefined);
    await client.end();
  }
}
