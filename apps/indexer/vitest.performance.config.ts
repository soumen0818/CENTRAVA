// The performance checks of the indexer (P10-T02, testing-strategy §2.6): `pnpm test:performance`
// from the root, and every night in CI. The world of the reliability suite at the real speed.
import { integrationTestConfig } from "@centrava/config/vitest";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    ...integrationTestConfig,
    include: ["test/performance/**/*.test.ts"],
    env: { SIMULATION_SPEED: "1" },
    testTimeout: 300_000,
    fileParallelism: false,
    // Show what was measured.
    silent: false,
  },
});
