# ADR-0018: Publish @centrava/stellar as an ESM-only tsdown bundle

- **Status:** Accepted (P3-T10, 2026-12-22). Licence latches removed 2026-12-23 after ADR-0013 was accepted; publishing is a manual founder step
- **Date:** 2026-12-22

## Context
`@centrava/stellar` is meant to be used outside Centrava (plan P3-T10, "tsup"). Inside the monorepo
it imports `@centrava/core`, which is private and will not be published, so a plain `tsc` build
would publish a package with an unresolvable dependency. The plan named tsup; tsup's README now
says it is not actively maintained and points to tsdown, its successor (verification log V47).
The Stellar SDK the package depends on requires Node.js 22.12+ and is ESM-first.

## Decision
- The monorepo keeps the plain `tsc` build (`dist/`), so apps and packages share one copy of
  `@centrava/core` classes such as `DomainError`.
- A separate publish build uses **tsdown** (exact pin, dev dependency of this package only) into
  `packages/stellar/publish/`: ESM only, target Node 22.12, declarations bundled. The few
  dependency-free parts of `@centrava/core` it uses (errors, `Result`) are bundled in; the build
  fails if anything else would be bundled (`onlyBundle`) or if the output would import anything but
  `@stellar/stellar-sdk` and Node built-ins (`onlyImport`).
- Network passphrases come from the SDK's `Networks` in this package (a test keeps them equal to
  core's copy), so the package does not pull in core's environment module and zod.
- `scripts/pack-publish.sh` writes a curated `package.json` (public fields, no workspace or private
  dependencies), packs the tarball and checks it: expected files only, no private references,
  installed into an empty project with npm (scripts disabled), a smoke test with golden values and
  a strict type check of a consumer file. CI runs it on every push.
- Two latches block publishing until the licence is decided: `"private": true` in the packed
  manifest and a failing `prepublishOnly` in `publish/`. Removing both, adding `license` and a
  LICENSE file, and publishing are a manual step for the founder.

## Consequences
- External users get a self-contained package with one dependency and complete types.
- Two builds of the same sources exist; the pack check keeps the published one honest.
- `DomainError` thrown by the published package is that package's own class: external code checks
  errors with the re-exported `isDomainError`.
- No CommonJS build. Node 22.12+ can `require()` ES modules; older tooling is out of scope.

## Alternatives considered
- tsup (as planned): works today but is no longer actively maintained.
- Publishing `@centrava/core` as well: exposes internal foundations (env, IDs, money) as a public
  API and ties their licence to the libraries'.
- Dropping `DomainError` from this package for its own error class: more mapping work in the API
  for no gain inside the monorepo.
- Dual ESM + CJS: the "dual package hazard" (two copies of classes) for little benefit.
