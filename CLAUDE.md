# CLAUDE.md — Agent Instructions for Centrava

Centrava is an open-source deposit attribution, double-entry ledger and reconciliation platform,
starting with Stellar (CAP-84 W addresses, CAP-67 unified events). It is financial
infrastructure. Correctness, evidence and security come before speed.

## Read first
1. `docs/plan/agent-playbook.md`: how to execute tasks (mandatory)
2. `docs/plan/implementation-plan.md`: phases, task IDs, acceptance criteria
3. `docs/discussion/spec-review.md`: what changed from the original research and why
4. Docs linked from the task you are working on; ADRs in `docs/decisions/index.md`

## Non-negotiable rules
- Money: integers only (`NUMERIC(39,0)` / `bigint` / decimal strings in JSON). No floats, no rounding.
- 64-bit routing IDs: `bigint` / strings, never JS `number`.
- Ledger: double-entry, balanced per asset, immutable. Corrections are new entries.
- Indexer: raw events + cursor commit together (TX1); processing is idempotent with DB unique constraints (TX2).
- Only allow-listed, derived SAC contract IDs can create deposits (fake-token defence).
- Tenant isolation: `tenantTx` + RLS on every API query; foreign IDs return 404.
- Never log or commit secrets. `.env.example` has placeholders only.
- Non-custodial: Centrava never holds keys that move funds.
- Verify Stellar/SDK/library APIs against the **installed** versions before use.
- Testnet must be unmistakable in UI; no production, audit or compliance claims.

## Conventions
- pnpm + Turborepo monorepo; TypeScript 6.0.x (strict); Biome; Vitest; Conventional Commits; small PRs.
- The root README.md is the project's front page: keep it organised, complete and current.
  Folder-level READMEs (apps, packages, contracts, spikes) are encouraged.
- `private/` is git-ignored and holds the founder's research (the "spec"). Never commit or
  publish it, and never quote it at length in public files.
- Update docs in the same PR as behaviour changes; supersede ADRs instead of editing them.
- Explain new concepts to the founder in plain language (PR "Learning note").

## Ask before
Publishing, deploying, making the repo public, enabling mainnet, spending money, deleting data,
or contacting third parties.
