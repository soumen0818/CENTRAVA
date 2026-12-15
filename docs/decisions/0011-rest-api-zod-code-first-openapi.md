# ADR-0011: REST /v1 with Zod code-first OpenAPI and RFC 9457 errors

- **Status:** Proposed
- **Date:** 2026-12-15

## Context
Spec §10.2 requires versioned JSON REST, boundary validation, stable error codes, pagination,
idempotency keys and OpenAPI documentation. Web and SDK need typed clients.

## Decision
- Zod schemas in `packages/schemas` are the single source for validation, TS types and the
  generated OpenAPI 3.1 document (committed; breaking-change diff in CI).
- Errors use RFC 9457 Problem Details plus a stable `code` and `request_id`.
- Cursor pagination, IETF `Idempotency-Key` semantics, TypeID resource IDs, money as strings.

## Consequences
- One schema language across API, web forms and SDK types.
- Code-first means the OpenAPI quality depends on schema descriptions: enforced in review.

## Alternatives considered
- Design-first (hand-written OpenAPI + codegen server stubs): good for large teams; duplicate
  effort for us.
- class-validator DTOs: a second validation system next to Zod.
