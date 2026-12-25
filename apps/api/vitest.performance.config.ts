// The performance checks of the API (P10-T02, testing-strategy §2.6): `pnpm test:performance` from
// the root, and every night in CI.
import { integrationTestConfig } from "@centrava/config/vitest";
import { nestVitestConfig } from "@centrava/config/vitest/nestjs";
import { defineConfig } from "vitest/config";

export default defineConfig({
  ...nestVitestConfig(),
  test: {
    ...integrationTestConfig,
    include: ["test/performance/**/*.test.ts"],
    hookTimeout: 300_000,
    testTimeout: 300_000,
    // Show what was measured.
    silent: false,
  },
});
