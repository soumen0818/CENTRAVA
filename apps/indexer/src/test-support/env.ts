import { STELLAR_PASSPHRASES } from "@centrava/core/env";
import { type IndexerEnv, indexerEnvSchema } from "../config/env.js";

/** A valid environment for tests (non-secret dummy values; never used outside tests). */
export function testIndexerEnv(overrides: Record<string, string> = {}): IndexerEnv {
  return indexerEnvSchema.parse({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    DATABASE_URL_SYSTEM: "postgresql://centrava_system:test@localhost:5432/centrava_test",
    STELLAR_NETWORK: "local",
    STELLAR_RPC_URLS: "http://localhost:8000/rpc",
    STELLAR_NETWORK_PASSPHRASE: STELLAR_PASSPHRASES.local,
    ...overrides,
  });
}
