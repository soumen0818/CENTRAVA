// End-to-end test on a real local Stellar network (P4-T11): `pnpm test:chain` from the root.
// It runs the built indexer (dist/main.js) as a child process, so no SWC plugin is needed here.
import { integrationTestConfig } from "@centrava/config/vitest";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    ...integrationTestConfig,
    // Deploying the vault and waiting for ledgers to close takes minutes, not seconds.
    hookTimeout: 600_000,
    testTimeout: 120_000,
    fileParallelism: false,
    // Show the measured credit times in CI logs.
    silent: false,
  },
});
