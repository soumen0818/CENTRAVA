# Architecture Decision Records (ADRs)

An ADR records one significant decision: its context, the choice, and the consequences. ADRs are
**never edited after acceptance**. To change a decision, write a new ADR that supersedes it.
Format: lightweight [MADR](https://adr.github.io/madr/). Learn more in
[`../learning/concepts-explained.md#adrs-architecture-decision-records`](../learning/concepts-explained.md#adrs-architecture-decision-records).

| # | Title | Status |
|---|---|---|
| [0001](0001-record-architecture-decisions.md) | Record architecture decisions | Accepted |
| [0002](0002-monorepo-pnpm-turborepo.md) | Monorepo with pnpm workspaces + Turborepo (+ Cargo workspace) | Proposed |
| [0003](0003-non-custodial-by-default.md) | Non-custodial by default | Accepted |
| [0004](0004-routing-strategies-and-random-ids.md) | Routing strategies (W, M, memo) and random routing IDs | Accepted |
| [0005](0005-ingest-process-split-rpc-source.md) | Two-stage indexer (ingest / process) behind a ChainSource | Proposed |
| [0006](0006-plain-postgresql-drizzle-rls.md) | Plain PostgreSQL + Drizzle, RLS as defence in depth | Proposed |
| [0007](0007-double-entry-ledger.md) | Strict double-entry ledger in PostgreSQL | Proposed |
| [0008](0008-postgres-jobs-transactional-outbox.md) | Postgres-backed jobs (pg-boss) + transactional outbox; no Redis in MVP | Proposed |
| [0009](0009-better-auth.md) | Better Auth for dashboard authentication | Accepted |
| [0010](0010-standard-webhooks.md) | Webhooks follow the Standard Webhooks spec | Proposed |
| [0011](0011-rest-api-zod-code-first-openapi.md) | REST /v1 with Zod code-first OpenAPI and RFC 9457 errors | Proposed |
| [0012](0012-integer-amounts.md) | Integer amounts: NUMERIC(39,0), bigint, strings in JSON | Proposed |
| [0013](0013-licensing.md) | Licensing: AGPL-3.0 apps + Apache-2.0 libraries | Accepted (2026-12-23) |
| [0014](0014-typescript-6-pin.md) | Pin TypeScript 6.0.x until NestJS supports TS 7 | Proposed |
| [0015](0015-nextjs-dashboard-same-origin-proxy.md) | Next.js dashboard talks to the API through a same-origin proxy | Proposed |
| [0016](0016-testing-toolchain.md) | Testing toolchain: Vitest, Testcontainers, Stellar quickstart, Playwright | Proposed |
| [0017](0017-typeid-uuidv7-ids.md) | TypeID public IDs over UUIDv7 primary keys | Proposed |
| [0018](0018-stellar-package-publish-build.md) | Publish @centrava/stellar as an ESM-only tsdown bundle | Accepted |
| [0019](0019-sdk-package-build.md) | Publish @centrava/sdk as plain ES modules built with tsc | Accepted |
| [0020](0020-website-in-the-dashboard-app.md) | The public website is part of the dashboard app | Accepted |
| [0021](0021-test-deposits-from-a-throwaway-payer.md) | Test deposits are paid by a throwaway account the API makes | Accepted |
| [0022](0022-documentation-under-the-website.md) | The documentation is shown at `/docs` of the website | Accepted |
| [0023](0023-terms-acceptance-at-sign-up.md) | Accepting the terms is part of the sign-up | Accepted |

## Template

```markdown
# ADR-NNNN: Title

- **Status:** Proposed | Accepted | Superseded by ADR-XXXX | Rejected
- **Date:** YYYY-MM-DD
- **Deciders:** …

## Context
What problem or force makes a decision necessary? Facts, constraints, links.

## Decision
The choice, stated plainly ("We will …").

## Consequences
Positive, negative, and follow-up work.

## Alternatives considered
Each option with the reason it was not chosen.
```
