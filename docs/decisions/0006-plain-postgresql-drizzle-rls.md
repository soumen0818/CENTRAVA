# ADR-0006: Plain PostgreSQL + Drizzle, RLS as defence in depth

- **Status:** Proposed
- **Date:** 2026-12-15

## Context
The spec selects Supabase PostgreSQL and Drizzle. Centrava is open source and must self-host
easily. Tenant isolation is critical.

## Decision
- PostgreSQL 17+ is the only required datastore. Supabase, Neon, RDS or self-hosted Postgres are
  all valid hosts. No Supabase-specific services (Auth, PostgREST, Realtime) are used.
- Drizzle ORM for schema and queries; reviewed SQL migrations; hand-written SQL for triggers,
  grants and RLS.
- Tenant isolation is enforced in services **and** by RLS (`FORCE`, transaction-local
  `app.org_id` / `app.environment`). Separate DB roles: `app` (RLS), `system` (indexer/worker),
  `migrate`.

## Consequences
- Portable; self-hosters need only Postgres.
- RLS adds some complexity (setting context per transaction; testing policies), offset by strong
  protection against IDOR bugs.

## Alternatives considered
- Supabase full stack: faster start, but locks self-hosters into Supabase.
- Prisma: valid, but Drizzle gives more explicit SQL control (spec §12.2).
