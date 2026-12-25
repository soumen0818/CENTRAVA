# ADR-0019: Publish @centrava/sdk as plain ES modules built with tsc

- **Status:** Accepted (P9-T01, 2026-12-25)
- **Date:** 2026-12-25

## Context
The SDK design (docs/api/sdk.md) planned a `tsup` build with both ES modules and CommonJS. tsup is no
longer actively maintained (V47), and ADR-0018 already chose ES modules only for `@centrava/stellar`.
Unlike that package, the SDK imports nothing internal, so it needs no bundler.

## Decision
- `tsc` compiles `src/` to `dist/`, and `dist/` is what gets published. No runtime dependencies.
- ES modules only, Node.js 22.12 or newer, where `require()` can load them.
- Three entries: `@centrava/sdk` (the client), `/webhooks` (needs `node:crypto`) and `/api` (generated).
- `pnpm sdk:pack` packs the tarball, checks its files, installs it into an empty project with npm, runs it
  with `import` and `require`, and type-checks a strict consumer. CI runs it on every push.
- Contract tests live in `apps/api` and `apps/worker`, because the SDK may not import internal packages.
- `baseUrl` is required until a hosted API exists.
- Publishing stays a manual step for the founder.

## Consequences
- The code we test is the code we publish, with one build and one copy of each error class.
- Projects on Node.js 20 or older cannot use the SDK.
- When a hosted API exists, `baseUrl` can become optional without breaking anyone.

## Alternatives considered
- tsup, ESM + CJS: unmaintained, and two copies of each class break `instanceof` checks.
- tsdown, as for `@centrava/stellar`: nothing to bundle here.
