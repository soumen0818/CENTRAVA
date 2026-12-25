// Shared Vitest settings for library packages. Plain ESM JavaScript so every config can load it
// without a TypeScript build step.

/** Unit tests: fast, no Docker, no network. `pnpm test`. */
/** @type {import('vitest/config').ViteUserConfig['test']} */
export const baseTestConfig = {
  include: ["src/**/*.test.{ts,tsx}", "test/**/*.test.{ts,tsx}"],
  exclude: ["**/node_modules/**", "test/integration/**", "test/reliability/**", "test/performance/**"],
  environment: "node",
  passWithNoTests: false,
  restoreMocks: true,
  clearMocks: true,
};

/** Integration tests: real PostgreSQL in Docker (Testcontainers). `pnpm test:integration`. */
/** @type {import('vitest/config').ViteUserConfig['test']} */
export const integrationTestConfig = {
  include: ["test/integration/**/*.test.ts"],
  environment: "node",
  passWithNoTests: false,
  restoreMocks: true,
  clearMocks: true,
  // Starting a database container takes a few seconds; queries against it are fast.
  hookTimeout: 120_000,
  testTimeout: 30_000,
};
