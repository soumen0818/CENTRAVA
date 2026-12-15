# ADR-0016: Testing toolchain: Vitest, Testcontainers, Stellar quickstart, Playwright

- **Status:** Proposed
- **Date:** 2026-12-15

## Context
Correctness claims (no duplicates, no gaps, tenant isolation) must be proven automatically. Real
Postgres features (RLS, triggers, constraints) and real chain behaviour must be tested, not
mocked.

## Decision
Vitest (unit, integration) with fast-check (property tests); Testcontainers for real Postgres;
the Stellar quickstart local network for chain integration in CI; Playwright + axe for browser
e2e; cargo test + proptest + cargo-fuzz for the contract; a nightly testnet smoke test.

## Consequences
- Slower CI than pure mocks; mitigated by path filters, caching and test sharding.
- High confidence in the money path.

## Alternatives considered
- Jest: slower, weaker ESM support.
- Mocked DB / mocked RPC only: would not catch RLS, constraint or protocol-shape bugs.
