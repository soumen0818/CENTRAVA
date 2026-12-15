# ADR-0015: Next.js dashboard talks to the API through a same-origin proxy

- **Status:** Proposed
- **Date:** 2026-12-15

## Context
The dashboard needs authenticated calls to the NestJS API. Cross-origin cookies are fragile
(third-party cookie restrictions), and CORS with credentials enlarges the attack surface.

## Decision
`apps/web` proxies `/api/*` to the API (Next.js rewrites, or route handlers if header control is
needed). The session cookie is first-party. The web app has no DB access and no server secrets
beyond the proxy target. Data views are client components using TanStack Query with generated
types. The shell and layout use server components.

## Consequences
- Simple, secure cookie handling; no CORS for the dashboard.
- One extra network hop (negligible).

## Alternatives considered
- BFF with server actions calling the DB directly: duplicates authorization logic outside the API.
- Separate API domain with CORS + credentials: cookie and CSRF complexity.
