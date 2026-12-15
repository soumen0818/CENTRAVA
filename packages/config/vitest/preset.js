// Shared Vitest settings for library packages. Plain ESM JavaScript so every config can load it
// without a TypeScript build step.
/** @type {import('vitest/config').ViteUserConfig['test']} */
export const baseTestConfig = {
  include: ["src/**/*.test.ts", "test/**/*.test.ts"],
  environment: "node",
  passWithNoTests: false,
  restoreMocks: true,
  clearMocks: true,
};
