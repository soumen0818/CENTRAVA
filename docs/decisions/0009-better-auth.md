# ADR-0009: Better Auth for dashboard authentication

- **Status:** Accepted (founder confirmed 2026-12-15)
- **Date:** 2026-12-15

## Context
Dashboard users need email/password, email verification, password reset, organizations and
members with roles, invitations, TOTP 2FA and session management. The spec warns that Supabase
Auth must not replace backend authorization (§12.2). Self-hosting requires auth data in our own
database.

## Decision
Use Better Auth (open source, TypeScript), mounted in the NestJS API under `/v1/auth`, with the
organization and two-factor plugins, storing data in our Postgres via its Drizzle adapter.
Authorization (permissions, tenant scope, RLS) remains our own code. API keys are our own
implementation (security-architecture §1.2).

## Consequences
- No external auth vendor; works fully self-hosted.
- We must track Better Auth security releases closely (Renovate, no auto-merge).
- *(verify in P5)*: custom roles and access control in the org plugin for our role set.

## Alternatives considered
- Supabase Auth: ties self-hosters to Supabase.
- Auth.js: weaker organization and 2FA support out of the box.
- Clerk / WorkOS (SaaS): excellent DX, but proprietary dependency and cost; not self-hostable.
- Roll our own: high security risk.
