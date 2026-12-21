// `pnpm db:migrate`: applies pending migrations as the owner role (DATABASE_URL_MIGRATE).
import { loadEnvOrExit, postgresUrl } from "@centrava/core/env";
import { z } from "zod";
import { runMigrations } from "../migrate.js";

const env = loadEnvOrExit("db:migrate", z.object({ DATABASE_URL_MIGRATE: postgresUrl() }));

/** The error with its cause: Drizzle hides PostgreSQL's reason there, and a refused connection has no message. */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if ("code" in error && error.code === "ECONNREFUSED") {
    return "cannot connect to PostgreSQL (is it running? start it with `pnpm dev:infra`)";
  }
  return error.cause instanceof Error ? `${error.message}\ncause: ${error.cause.message}` : error.message;
}

try {
  const { applied, total } = await runMigrations(env.DATABASE_URL_MIGRATE);
  process.stdout.write(`db:migrate: applied ${applied} migration(s); database is at ${total}/${total}\n`);
} catch (error) {
  process.stderr.write(`db:migrate: failed: ${describe(error)}\n`);
  process.exitCode = 1;
}
