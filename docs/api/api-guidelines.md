# API Design Guidelines

> **Status:** Proposed · **Related:** ADR-0011 · Applies to every public endpoint under `/v1`.
> Inspired by industry practice (Stripe, GitHub, Google AIP), adapted to Centrava.

## 1. Basics

| Rule | Detail |
|---|---|
| Style | Resource-oriented REST over HTTPS, JSON only (`application/json; charset=utf-8`) |
| Base URL | `https://api.<domain>/v1` (self-hosted: configurable) |
| Versioning | URL major version (`/v1`). Non-breaking additions do not bump it. Webhook payloads carry `api_version` (date). Breaking changes require `/v2` + a deprecation window ≥ 6 months. |
| Naming | plural kebab-case paths (`/deposit-addresses`), `snake_case` JSON fields, `object` field on every resource (`"object": "deposit"`) |
| IDs | TypeIDs (`cus_01h…`). Opaque to clients. Prefix tells the type. |
| Environment | determined by the API key (`ck_test_…` → testnet, `ck_live_…` → mainnet). Dashboard sessions send `Centrava-Environment: testnet|mainnet`. Every response includes `"environment"` where relevant. |
| Contract | OpenAPI 3.1 **generated from Zod schemas** in `packages/schemas` (code-first, single source). The generated `openapi.json` is committed and diffed in CI. Unreviewed breaking changes fail the build. |

## 2. Authentication

- Server-to-server: `Authorization: Bearer ck_test_…`. Keys are scoped to org + environment +
  permissions (see security-architecture §3).
- Dashboard: HTTP-only, `Secure`, `SameSite=Lax` session cookie from Better Auth, through the
  same-origin proxy. Mutating requests require a CSRF token (double-submit) or `Origin` check.
- Unauthenticated → `401`. Authenticated but not permitted → `403`. A resource in another tenant
  → **`404`** (never confirm existence).

## 3. Money and big numbers

- Amounts are **decimal strings of raw integer units**: `"amount": "1250000000"`.
- Responses also include `amount_formatted` (exact decimal string using the asset's decimals,
  never rounded) and `asset.decimals`.
- Requests that take amounts (Beta: payouts) accept only raw-unit strings, validated against
  `^[0-9]{1,39}$` and range.
- Routing IDs are strings (`"routing_id": "8371926450012345678"`).
- **No JSON numbers for money or 64-bit IDs. Ever.**

## 4. Timestamps

ISO-8601 UTC with milliseconds (`2026-12-15T10:21:05.118Z`). Chain-derived objects include
both `ledger` (sequence) and `ledger_closed_at`.

## 5. Pagination (cursor-based)

```
GET /v1/deposits?limit=50&starting_after=dep_01jf…
→ { "object": "list", "data": [...], "has_more": true, "next_cursor": "dep_01jg…" }
```

- `limit` 1–100, default 25. Order: newest first by default (`created_at DESC, id DESC`),
  which is stable because UUIDv7 IDs are time-ordered.
- `starting_after` / `ending_before` take an object ID. No offset pagination: it is slow and
  unstable on growing tables.

## 6. Filtering and expansion

- Filters as query params: `status=unmatched`, `customer=cus_…`, `asset=ast_…`,
  `created[gte]=…`, `created[lt]=…`, `ledger[gte]=…`.
- Unknown params → `400` (no silent ignoring).
- `expand[]=customer` to inline related objects (whitelisted per endpoint, max depth 2).

## 7. Errors: RFC 9457 Problem Details

```http
HTTP/1.1 409 Conflict
Content-Type: application/problem+json
Centrava-Request-Id: req_01jfz…

{
  "type": "https://docs.<domain>/errors/idempotency_key_reused",
  "title": "Idempotency key reused with a different request",
  "status": 409,
  "code": "idempotency_key_reused",
  "detail": "The Idempotency-Key 'a1b2…' was used with a different request body.",
  "request_id": "req_01jfz…",
  "errors": [ { "field": "customer", "code": "required", "message": "customer is required" } ]
}
```

- `code` is **stable** and documented. Clients branch on `code`, never on `title`/`detail`.
- Never return stack traces, SQL or internal hostnames.
- The catalogue lives in `packages/schemas/src/errors.ts`, and the docs page is generated from it.

| HTTP | Typical codes |
|---|---|
| 400 | `invalid_request`, `validation_failed`, `unknown_parameter` |
| 401 | `unauthenticated`, `api_key_revoked`, `api_key_expired` |
| 403 | `permission_denied`, `environment_disabled` (mainnet not enabled) |
| 404 | `resource_not_found` |
| 409 | `conflict`, `idempotency_key_reused`, `idempotency_request_in_progress`, `external_ref_taken` |
| 422 | `destination_not_found_on_chain`, `asset_not_allowed`, `routing_strategy_unsupported` |
| 429 | `rate_limited` (+ `Retry-After`) |
| 500/503 | `internal_error`, `service_unavailable` |

## 8. Idempotency

Follows the IETF `Idempotency-Key` header draft semantics:

- Accepted on all `POST` endpoints. **Required** on `POST /v1/deposit-addresses` and on any future
  money-moving or recording endpoint.
- Key: client-generated, ≤ 255 chars (UUIDv4 recommended). Scope: org + environment. Stored 24 h.
- The same key with the same request (method + path + body fingerprint) returns the stored
  response, with header `Idempotent-Replayed: true`.
- The same key with a different request → `409 idempotency_key_reused`. A concurrent duplicate
  → `409 idempotency_request_in_progress`.

## 9. Rate limits

- Default per API key: 100 req/s burst, 25 req/s sustained (token bucket). Per IP for
  unauthenticated routes.
- Headers: `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` (IETF RateLimit header
  draft), plus `Retry-After` on 429.
- MVP stores counters in Postgres (or in memory per instance). Redis only if measurements require
  it.

## 10. Standard headers

| Header | Direction | Purpose |
|---|---|---|
| `Centrava-Request-Id` | response | unique per request, also in logs and errors. Clients may send `X-Request-Id`, which is echoed and logged as `client_request_id`. |
| `Idempotency-Key` | request | see §8 |
| `Idempotent-Replayed` | response | `true` on replay |
| `Centrava-Environment` | request (dashboard) | environment selection |
| `traceparent` | both | W3C trace context (OpenTelemetry) |

## 11. Design checklist for every new endpoint

- [ ] Zod request/response schemas in `packages/schemas`, with examples and descriptions.
- [ ] Permission declared (`@RequirePermission('customers:write')`).
- [ ] Tenant + environment scoping through the DB helper (RLS active).
- [ ] Idempotency for `POST`.
- [ ] Errors from the catalogue only.
- [ ] Pagination for lists.
- [ ] Audit log for sensitive actions.
- [ ] Contract test + e2e test + OpenAPI snapshot updated.
- [ ] Docs page / guide updated.
