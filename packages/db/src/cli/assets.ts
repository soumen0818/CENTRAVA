// `pnpm db:assets`: adds the well-known assets of STELLAR_NETWORK (asset-catalogue.ts), as the owner role.
// Safe to run again and in production: it adds no sample data and changes no existing row.
import { loadEnvOrExit, postgresUrl } from "@centrava/core/env";
import { z } from "zod";
import { addCatalogueAssets } from "../asset-catalogue.js";

const env = loadEnvOrExit(
  "db:assets",
  z.object({ DATABASE_URL_MIGRATE: postgresUrl(), STELLAR_NETWORK: z.enum(["local", "testnet"]) }),
);

try {
  const { inserted, total } = await addCatalogueAssets(env.DATABASE_URL_MIGRATE, `stellar:${env.STELLAR_NETWORK}`);
  process.stdout.write(`db:assets: ${env.STELLAR_NETWORK} has ${total} known asset(s); added ${inserted}\n`);
} catch (error) {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  process.stderr.write(`db:assets: failed: ${cause instanceof Error ? cause.message : String(cause)}\n`);
  process.exitCode = 1;
}
