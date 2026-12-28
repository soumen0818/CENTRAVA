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
| Status codes | `200` read or change, `201` created. A get-or-create endpoint (`POST /v1/deposit-addresses`) answers `201` when it created the object and `200` when it returns the one that already existed (same body shape; `existing` in the route contract). A replay with the same `Idempotency-Key` repeats the original status. |
| Environment | determined by the API key (`ck_test_…` → testnet, `ck_live_…` → mainnet). Dashboard sessions send `Centrava-Environment: testnet|mainnet` and `Centrava-Organization: org_…`. Every response includes `"environment"` where relevant. |
| Contract | OpenAPI 3.1 **generated from Zod route contracts** in `packages/schemas/src/routes` (`defineRoute`; code-first, single source). The API mounts each handler with `@Route(contract)`, so method, path, status, input and output cannot differ from the document. `pnpm api:contract` writes `packages/schemas/openapi.json` and regenerates the typed client (`@centrava/sdk/api`, P5-T14); CI fails when either committed copy is out of date. Automatic breaking-change detection against the last release is added with the first release (P10-T08); until then `/v1` has no external users. |

## 2. Authentication

- Server-to-server: `Authorization: Bearer ck_test_…`. Keys are scoped to org + environment +
  permissions (see security-architecture §3).
- Dashboard: HTTP-only, `Secure`, `SameSite=Lax` session cookie from Better Auth, through the
  same-origin proxy. Mutating requests must carry the dashboard's `Origin` (checked by the API; no CSRF token needed).
- Unauthenticated → `401` with `WWW-Authenticate: Bearer realm="Centrava"`. Authenticated but
  not permitted → `403`. A resource in another tenant → **`404`** (never confirm existence).
- Every operation states its permission (`x-centrava-permission` in OpenAPI) or that it is
  public (`security: []`). `GET /v1/whoami` shows what the current credentials resolve to.
- A dashboard session must send `Centrava-Environment` (missing or invalid → `400
  invalid_request`) and send changes from the dashboard's origin (`origin_not_allowed` otherwise).
  It acts in the organization named by `Centrava-Organization` (`org_…`), or in the session's active
  organization without it; not being a member answers `no_active_organization`. With an API key
  both headers may be left out; if sent, they must match the key.
- Sign-up, sign-in, sessions, 2FA and creating an organization live under **`/v1/auth`** and
  follow **Better Auth's own protocol** (ADR-0009), which the dashboard uses through Better Auth's
  client: its request and response shapes and its error bodies (`{ "code", "message" }`), not our
  problem documents. They are not in the OpenAPI document. Only allow-listed endpoints are served
  (`apps/api/src/auth/auth-endpoints.ts`); any other path under `/v1/auth` answers our usual 404
  problem document. Security headers, request IDs and logging are the same as everywhere else.

## 3. Money and big numbers

- Amounts are **decimal strings of raw integer units**: `"amount": "1250000000"`.
- Responses also include `amount_formatted` (exact decimal string using the asset's decimals,
  never rounded; trailing zeros are dropped: `"125"`, `"0.0000005"`) and `asset.decimals`.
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
  `created[gte]=…`, `created[lt]=…`, `ledger[gte]=…`, `ledger[lt]=…`. Ranges are half-open
  (`gte` included, `lt` excluded) so consecutive windows never overlap. Timestamps are RFC 3339
  with an offset (`Z` or `+02:00`; encode `+` as `%2B`). The query parser is Express's `simple`
  one: `created[gte]` is a literal parameter name, never a nested object (V68).
- Unknown query parameters and body fields → `400 unknown_parameter` (no silent ignoring). Request
  schemas are `z.strictObject`; a test walks every contract to enforce it.
- Responses are serialized through the contract's response schema: a field the schema does not
  list is dropped, so an internal column cannot leak by accident.
- `expand[]=customer` to inline related objects (whitelisted per endpoint, max depth 2). Repeat
  the parameter for several. An expansion shows another resource, so it also needs that
  resource's read permission (`customer` → `customers:read`, `journal_entry` → `ledger:read`),
  else `403 permission_denied`. Expansions are loaded for the whole page in one query each, never
  per item.
- Lists page by keyset on the time-ordered ID (`id < cursor ORDER BY id DESC`): rows that arrive
  while a client pages have newer IDs and land before its cursor, so a page never repeats or skips
  a row that existed when the first page was read (tested under concurrent inserts, P5-T10).

## 7. Errors: RFC 9457 Problem Details

```http
HTTP/1.1 409 Conflict
Content-Type: application/problem+json
Centrava-Request-Id: req_01jfz…

{
  "type": "https://github.com/soumen0818/CENTRAVA/blob/main/docs/api/errors.md#idempotency_key_reused",
  "title": "Idempotency key reused with a different request",
  "status": 409,
  "code": "idempotency_key_reused",
  "detail": "The Idempotency-Key was used with a different request body.",
  "request_id": "req_01jfz…"
}
```

- `code` is **stable** and documented. Clients branch on `code`, never on `title`/`detail`.
- Never return stack traces, SQL or internal hostnames.
- The catalogue lives in `packages/schemas/src/errors/catalogue.ts`; the page
  [`docs/api/errors.md`](errors.md) is generated from it, and each `type` URI links to the code's
  section there (also `/errors` on the documentation site; the `type` URIs move there when it has a public address).
- Validation errors list fields in `errors`: `field` is `body.…`, `query.…` or `params.…` plus the
  path; `code` is one of `required`, `invalid_type`, `invalid_format`, `invalid_value`, `too_small`,
  `too_big`, `unknown_field`, `invalid`. Rejected values are never echoed back.
- When every failing field is unknown, the code is `unknown_parameter`; otherwise
  `validation_failed`. A body on an endpoint that takes none is `invalid_request`; a body that is
  not JSON is `unsupported_media_type`; more than 100 KB is `payload_too_large`.
- Unexpected errors are `internal_error` with a generic `detail`; the stack trace is logged with
  the same `request_id`.

| HTTP | Typical codes |
|---|---|
| 400 | `invalid_request`, `validation_failed`, `unknown_parameter`, `idempotency_key_missing` |
| 401 | `unauthenticated`, `api_key_revoked`, `api_key_expired` |
| 403 | `permission_denied`, `environment_disabled` (mainnet not enabled), `no_active_organization`, `two_factor_required`, `reauthentication_required`, `origin_not_allowed` |
| 404 | `resource_not_found` |
| 409 | `conflict`, `idempotency_request_in_progress`, `external_ref_taken`, `destination_already_registered`, `destination_archived`, `exception_closed`, `last_owner`, `member_exists`, `invitation_pending`, `invitation_not_pending`, `invitation_limit_reached`, `reconciliation_limit_reached`, `two_factor_setup_required` |
| 422 | `idempotency_key_reused`, `destination_not_found_on_chain`, `destination_unsupported`, `asset_not_allowed`, `routing_strategy_unsupported` |
| 429 | `rate_limited` (+ `Retry-After`) |
| 500/503 | `internal_error`, `service_unavailable` |

## 8. Idempotency

Follows the IETF `Idempotency-Key` header draft (draft-ietf-httpapi-idempotency-key-header-09,
verification log V62). Built in P5-T05 (`apps/api/src/http/idempotency.ts`).

- Accepted on every protected `POST` endpoint. **Required** (`400 idempotency_key_missing`) on
  `POST /v1/deposit-addresses` and on any future money-moving or recording endpoint; a contract
  says so with `idempotency: "required"`. An endpoint whose response must never be stored opts out
  with a reason and refuses the header (`400 invalid_request`) rather than ignoring it: today only
  `POST /v1/api-keys`, whose response holds the secret.
- Value: a structured-field string, `Idempotency-Key: "8e03978e-40d5-43e8-bc93-6894a57f9324"`
  (1–255 printable ASCII characters inside the quotes; a UUIDv4 is recommended). The unquoted form
  is also accepted, because many clients send it.
- Scope: organization + environment. Stored 24 hours from the first request; after that the key
  may be used again for a new request.
- Fingerprint: SHA-256 of method, path, query and body, with JSON object keys sorted (so key order
  and whitespace do not matter).
- The same key with the same request returns the stored status and body, with the Centrava header
  `Idempotent-Replayed: true` (the draft defines no replay header). Access is checked again on
  every replay.
- The same key with a different request → `422 idempotency_key_reused`. The same key while the
  first request is still running → `409 idempotency_request_in_progress`.
- Only successful (2xx) responses are stored. The stored response and the request's own changes
  are committed in **one database transaction**, so a request that fails or crashes leaves no
  changes and no key behind: retrying with the same key simply runs it again. A key can never be
  stuck "in progress".

## 9. Rate limits

Token buckets (P5-T06, `apps/api/src/http/rate-limit`). A bucket holds up to *burst* requests and
refills at a sustained rate, so a client may send a burst at once and then the sustained rate for
as long as it likes.

| Policy | Key | Default (env) | Applies to |
|---|---|---|---|
| `api_key` | the API key | 100 at once, 25/s (`RATE_LIMIT_BURST`, `RATE_LIMIT_PER_SECOND`) | every request with that key |
| `member` | signed-in member + organization | same as `api_key` | every dashboard request |
| `ip` | client address | 60 at once, 10/s (`RATE_LIMIT_IP_BURST`, `RATE_LIMIT_IP_PER_SECOND`) | public routes (reference, OpenAPI, `/v1/auth/*` on top of Better Auth's own limits) |
| `auth_failure` | client address | same as `ip`, separate bucket | each failed authentication; when empty, the address is refused **before** its credentials are checked |

- Health probes (`/healthz`, `/readyz`) are exempt: their contracts say `rateLimit: { exempt }`.
  Only public routes can be exempt.
- Headers (IETF draft-ietf-httpapi-ratelimit-headers-12, which replaced the older
  `RateLimit-Limit` / `-Remaining` / `-Reset` trio): `RateLimit-Policy: "api_key";q=100;w=4`
  (quota, seconds to refill from empty) and `RateLimit: "api_key";a=99;w=1` (left now, seconds
  until full) on limited responses. Refused: `429 rate_limited` with `Retry-After` (seconds).
- An IPv6 address counts as its /64 network.
- The client address is the TCP peer unless `TRUST_PROXY` names the proxies allowed to report it
  (`X-Forwarded-For`). Set it when the API runs behind a load balancer or the dashboard's proxy,
  or every user shares the proxy's budget; never wider than your real proxies.
- Buckets live in each API process (bounded memory). With several replicas, each enforces its own
  budget; a shared store (Postgres, or Redis if measurements require it) comes when the API runs
  more than one replica.

**Limits on how much one account can create** (testnet; ask us before relying on more):

| What | Limit | Answer |
|---|---|---|
| Vaults per environment, archived ones included | 25 | 409 `destination_limit_reached` |
| Invitations per organization in 24 hours, cancelled ones included | 50 | 409 `invitation_limit_reached` |
| Organizations one person owns | 5 | 403 from Better Auth |
| Members per organization | 100 | refused when the invitation is accepted |

## 10. Standard headers

| Header | Direction | Purpose |
|---|---|---|
| `Centrava-Request-Id` | response | unique per request, also in logs and errors. Clients may send `X-Request-Id`, which is echoed and logged as `clientRequestId`. |
| `Idempotency-Key` | request | see §8 |
| `Idempotent-Replayed` | response | `true` on replay |
| `Centrava-Environment` | request (dashboard) | environment selection |
| `Centrava-Organization` | request (dashboard) | organization selection; membership is still checked |
| `traceparent` | both | W3C trace context: the caller's trace ID, or a new one, comes back and is in our logs |

## 11. Design checklist for every new endpoint

- [ ] Route contract (`defineRoute`) in `packages/schemas/src/routes`, listed in `ROUTES`, with
  descriptions and examples; strict request objects; `pnpm api:contract` run and committed.
- [ ] Permission declared (`@RequirePermission('customers:write')`).
- [ ] Tenant + environment scoping through the DB helper (RLS active).
- [ ] Idempotency for `POST`.
- [ ] Errors from the catalogue only.
- [ ] Pagination for lists.
- [ ] Audit log for sensitive actions.
- [ ] Contract test + e2e test + OpenAPI snapshot updated.
- [ ] Docs page / guide updated.
