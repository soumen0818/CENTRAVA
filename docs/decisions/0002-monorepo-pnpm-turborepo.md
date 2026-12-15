# ADR-0002: Monorepo with pnpm workspaces + Turborepo (+ Cargo workspace)

- **Status:** Proposed
- **Date:** 2026-12-15

## Context
Five apps (api, indexer, worker, web, docs), shared packages (schemas, db, ledger, stellar, ui,
sdk) and a Rust contract must evolve together. API contract changes must update the SDK and web
in the same PR.

## Decision
A single repository: pnpm workspaces for TypeScript, Turborepo for cached task orchestration, and
a Cargo workspace under `contracts/`. Boundaries are enforced with dependency-cruiser.

## Consequences
- Atomic cross-cutting changes; one CI; shared tooling.
- CI must use path filters and caching to stay fast.
- Published packages (SDK, stellar codec) are versioned independently with Changesets.

## Alternatives considered
- Polyrepo: version skew between API, SDK and web; heavy coordination for one maintainer.
- Nx: more powerful but more complex; Turborepo is sufficient.
