// Chain integration tests: a real local Stellar network (quickstart). `pnpm test:chain`.
import { integrationTestConfig } from "@centrava/config/vitest";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    ...integrationTestConfig,
    // Each step waits for ledgers to close (about 1 s each on the local network).
    hookTimeout: 300_000,
    testTimeout: 120_000,
    fileParallelism: false,
  },
});
