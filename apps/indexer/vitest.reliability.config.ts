// The reliability suite (P10-T01, testing-strategy §2.5): `pnpm test:reliability` from the root, and
// every night in CI. The real indexer on a real PostgreSQL in Docker, with a simulated Stellar RPC.
import { integrationTestConfig } from "@centrava/config/vitest";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    ...integrationTestConfig,
    include: ["test/reliability/**/*.test.ts"],
    testTimeout: 120_000,
    // One file at a time: the scenarios measure time, so they must not compete for the processor.
    fileParallelism: false,
    // Show what was measured.
    silent: false,
  },
});
