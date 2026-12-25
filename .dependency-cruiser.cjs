// Module boundaries (docs/engineering/repository-structure.md §2), checked by `pnpm lint:deps`.
// A rule that matches is a violation: `from` may not import `to`.
// Run after `pnpm build`: imports by package name resolve to each package's dist/ types.

/** Any internal package except the ones listed. `config` (shared tsconfig/vitest presets) is always allowed. */
const packagesExcept = (...allowed) => `^packages/(?!(${[...allowed, "config"].join("|")})/)`;

const NODE_IO = "^(node:)?(fs|fs/promises|net|http|https|http2|child_process|dgram|cluster|worker_threads)$";

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      comment:
        "Circular imports make modules hard to reason about and to test. The vendored hey-api client runtime in sdk/src/generated is third-party code and exempt.",
      from: { pathNot: "^packages/sdk/src/generated/(client|core)/" },
      to: { circular: true },
    },
    {
      name: "not-to-unresolvable",
      severity: "error",
      comment: "Every import must resolve (a missing dependency in package.json shows up here).",
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: "no-app-to-app",
      severity: "error",
      comment: "Apps never import another app; share code through packages/.",
      from: { path: "^apps/([^/]+)/" },
      to: { path: "^apps/", pathNot: "^apps/$1/" },
    },
    {
      name: "no-package-to-app",
      severity: "error",
      comment: "Packages never depend on apps.",
      from: { path: "^packages/" },
      to: { path: "^apps/" },
    },
    {
      name: "core-imports-nothing-internal",
      severity: "error",
      from: { path: "^packages/core/" },
      to: { path: packagesExcept("core") },
    },
    {
      name: "sdk-imports-nothing-internal",
      severity: "error",
      comment: "The SDK is published on its own; it may only contain copied, generated types.",
      from: { path: "^packages/sdk/" },
      to: { path: packagesExcept("sdk") },
    },
    {
      name: "ledger-only-core",
      severity: "error",
      comment: "The ledger is pure domain logic: no database, no Stellar, no I/O.",
      from: { path: "^packages/ledger/" },
      to: { path: packagesExcept("core", "ledger") },
    },
    {
      name: "ledger-no-io",
      severity: "error",
      from: { path: "^packages/ledger/src/" },
      to: { dependencyTypes: ["core"], path: NODE_IO },
    },
    {
      name: "stellar-only-core",
      severity: "error",
      from: { path: "^packages/stellar/" },
      to: { path: packagesExcept("core", "stellar") },
    },
    {
      name: "schemas-only-core",
      severity: "error",
      from: { path: "^packages/schemas/" },
      to: { path: packagesExcept("core", "schemas") },
    },
    {
      name: "db-only-core-and-ledger",
      severity: "error",
      from: { path: "^packages/db/" },
      to: { path: packagesExcept("core", "ledger", "db") },
    },
    {
      name: "observability-only-core",
      severity: "error",
      from: { path: "^packages/observability/" },
      to: { path: packagesExcept("core", "observability") },
    },
    {
      name: "ui-only-core",
      severity: "error",
      comment: "UI runs in the browser: no db, no Stellar server code, no Node-only modules.",
      from: { path: "^packages/ui/" },
      to: { path: packagesExcept("core", "ui") },
    },
    {
      name: "ui-no-node-builtins",
      severity: "error",
      from: { path: "^packages/ui/src/", pathNot: "\\.test\\.tsx?$" },
      to: { dependencyTypes: ["core"] },
    },
    {
      name: "frontends-only-ui-schemas-core",
      severity: "error",
      comment:
        "The dashboard and docs site never import db, ledger, stellar or observability code. They call the API through the generated client in sdk. Browser tests (e2e/) start the whole stack, so they may use the test database.",
      from: { path: "^apps/(web|docs)/", pathNot: "^apps/web/e2e/" },
      to: { path: packagesExcept("ui", "schemas", "core", "sdk") },
    },
    {
      name: "examples-only-sdk",
      severity: "error",
      comment: "Examples are what a customer would write: the published SDK and nothing internal.",
      from: { path: "^examples/" },
      to: { path: ["^apps/", "^packages/(?!sdk/)"] },
    },
    {
      name: "nothing-imports-examples",
      severity: "error",
      from: { path: "^(apps|packages)/" },
      to: { path: "^examples/" },
    },
    {
      name: "no-dev-deps-in-production-code",
      severity: "error",
      comment: "Production code may not import devDependencies (they are not installed in images).",
      from: {
        path: "^(apps|packages)/[^/]+/(src|app)/",
        // src/testing/ holds helpers exported as `<package>/testing` for other packages' tests.
        pathNot: ["\\.test\\.tsx?$", "/test-support/", "^packages/[^/]+/src/testing/"],
      },
      // A peer dependency (React in packages/ui) is also a devDependency for local tests, but the
      // consuming app installs it as a real dependency.
      to: { dependencyTypes: ["npm-dev"], dependencyTypesNot: ["type-only", "npm-peer"] },
    },
    {
      name: "no-testing-helpers-in-production-code",
      severity: "error",
      comment: "`<package>/testing` helpers (fakes, test databases) are for tests only.",
      from: {
        path: "^(apps|packages)/[^/]+/(src|app)/",
        pathNot: ["\\.test\\.tsx?$", "/test-support/", "^packages/[^/]+/src/testing/"],
      },
      to: { path: "^packages/[^/]+/(src|dist)/testing/" },
    },
  ],
  options: {
    // Imports by package name (`@centrava/core`) resolve to that package's `dist/`. Keep those
    // edges so boundary rules see them, but do not crawl inside build output.
    doNotFollow: { path: ["node_modules", "(^|/)dist/"] },
    exclude: {
      path: ["(^|/)(\\.next|\\.turbo|coverage)/", "^(apps|packages)/[^/]+/dist/.+\\.map$", "next-env\\.d\\.ts$"],
    },
    // Also see type-only imports. NodeNext `./x.js` specifiers resolve to `./x.ts` automatically.
    tsPreCompilationDeps: true,
    combinedDependencies: false,
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["types", "import", "default"],
      extensions: [".ts", ".tsx", ".js", ".mjs", ".cjs", ".json"],
      mainFields: ["types", "module", "main"],
    },
  },
};
