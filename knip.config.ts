// Finds unused files, exports and dependencies: `pnpm lint:unused`.
import type { KnipConfig } from "knip";

const config: KnipConfig = {
  // The P0 spike is a standalone package with its own lockfile; it is not part of the workspace.
  ignore: ["spikes/**"],
  ignoreExportsUsedInFile: true,
  workspaces: {
    ".": {
      entry: ["scripts/*.ts"],
    },
    "packages/*": {
      // Package entry points are their public API (package.json `exports` points at dist/).
      entry: ["src/index.ts", "src/*/index.ts"],
      project: ["src/**/*.ts"],
    },
    "packages/db": {
      entry: ["src/index.ts", "src/testing/index.ts", "src/cli/*.ts", "test/integration/**/*.test.ts"],
      project: ["src/**/*.ts", "test/**/*.ts"],
      vitest: { config: ["vitest.config.ts", "vitest.integration.config.ts"] },
    },
    "packages/stellar": {
      // src/testing/index.ts is the `@centrava/stellar/testing` entry; src/cli/* are run by package scripts.
      entry: ["src/*/index.ts", "src/cli/*.ts"],
      project: ["src/**/*.ts", "test/**/*.ts"],
    },
    "packages/schemas": {
      // src/cli/generate-contract.ts is run by `pnpm api:contract` (and CI with --check).
      entry: ["src/index.ts", "src/cli/*.ts"],
      project: ["src/**/*.ts"],
    },
    "packages/config": {
      entry: ["vitest/*.js"],
    },
  },
};

export default config;
