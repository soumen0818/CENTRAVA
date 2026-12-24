import { STELLAR_PASSPHRASES } from "@centrava/core/env";
import { type ApiEnv, apiEnvSchema } from "../config/env.js";

/** A valid environment for tests (non-secret dummy values; never used outside tests). */
export function testApiEnv(overrides: Record<string, string> = {}): ApiEnv {
  return apiEnvSchema.parse({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    APP_URL: "http://localhost:3000",
    API_URL: "http://localhost:4000",
    DATABASE_URL_APP: "postgresql://centrava_app:test@127.0.0.1:1/centrava_test",
    DATABASE_URL_AUTH: "postgresql://centrava_auth:test@127.0.0.1:1/centrava_test",
    BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef0123456789",
    BETTER_AUTH_URL: "http://localhost:4000",
    API_KEY_PEPPER_V1: "test-only-pepper-0123456789abcdef0123456789",
    // The worker's test value too, so tests can open what the API sealed.
    WEBHOOK_SECRET_KEK: "test-only-kek-0123456789abcdef0123456789abcd",
    // Tests never call Have I Been Pwned; password-breach.test.ts injects a fake checker.
    PASSWORD_BREACH_CHECK: "off",
    // High enough that ordinary tests never meet a limit; rate-limit.test.ts sets its own.
    RATE_LIMIT_BURST: "100000",
    RATE_LIMIT_PER_SECOND: "100000",
    RATE_LIMIT_IP_BURST: "100000",
    RATE_LIMIT_IP_PER_SECOND: "100000",
    STELLAR_NETWORK: "local",
    STELLAR_RPC_URLS: "http://localhost:8000/rpc",
    STELLAR_NETWORK_PASSPHRASE: STELLAR_PASSPHRASES.local,
    ...overrides,
  });
}
