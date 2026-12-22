// `pnpm db:seed`: adds the demo organization with sample data, as the owner role. Development only.
import { loadEnvOrExit, postgresUrl } from "@centrava/core/env";
import { z } from "zod";
import { DEMO_ORGANIZATION, seedDemo } from "../seed.js";

const env = loadEnvOrExit(
  "db:seed",
  z.object({ DATABASE_URL_MIGRATE: postgresUrl(), NODE_ENV: z.string().default("development") }),
);

if (env.NODE_ENV === "production") {
  process.stderr.write("db:seed: refused: sample data is never added when NODE_ENV=production\n");
  process.exit(1);
}

function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if ("code" in error && error.code === "ECONNREFUSED") {
    return "cannot connect to PostgreSQL (is it running? start it with `pnpm dev:infra`, then `pnpm db:migrate`)";
  }
  return error.cause instanceof Error ? `${error.message}\ncause: ${error.cause.message}` : error.message;
}

try {
  const { inserted } = await seedDemo(env.DATABASE_URL_MIGRATE);
  const total = Object.values(inserted).reduce((sum, n) => sum + n, 0);
  const detail = Object.entries(inserted)
    .map(([table, n]) => `${table} ${n}`)
    .join(", ");
  process.stdout.write(
    total === 0
      ? `db:seed: "${DEMO_ORGANIZATION.name}" is already seeded; nothing changed\n`
      : `db:seed: seeded "${DEMO_ORGANIZATION.name}" (${detail})\n`,
  );
} catch (error) {
  process.stderr.write(`db:seed: failed: ${describe(error)}\n`);
  process.exitCode = 1;
}
