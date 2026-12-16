// `pnpm db:migrate`: applies pending migrations as the owner role (DATABASE_URL_MIGRATE).
import { loadEnvOrExit, postgresUrl } from "@centrava/core/env";
import { z } from "zod";
import { runMigrations } from "../migrate.js";

const env = loadEnvOrExit("db:migrate", z.object({ DATABASE_URL_MIGRATE: postgresUrl() }));

try {
  const { applied, total } = await runMigrations(env.DATABASE_URL_MIGRATE);
  process.stdout.write(`db:migrate: applied ${applied} migration(s); database is at ${total}/${total}\n`);
} catch (error) {
  process.stderr.write(`db:migrate: failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
