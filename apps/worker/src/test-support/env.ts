import { STELLAR_PASSPHRASES } from "@centrava/core/env";
import { type WorkerEnv, workerEnvSchema } from "../config/env.js";

/** A valid environment for tests (non-secret dummy values; never used outside tests). */
export function testWorkerEnv(overrides: Record<string, string> = {}): WorkerEnv {
  return workerEnvSchema.parse({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    DATABASE_URL_SYSTEM: "postgresql://centrava_system:test@localhost:5432/centrava_test",
    WEBHOOK_SECRET_KEK: "test-only-kek-0123456789abcdef0123456789abcd",
    STELLAR_NETWORK: "local",
    STELLAR_RPC_URLS: "http://localhost:8000/rpc",
    STELLAR_NETWORK_PASSPHRASE: STELLAR_PASSPHRASES.local,
    ...overrides,
  });
}
