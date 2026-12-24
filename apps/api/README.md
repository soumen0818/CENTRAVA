# @centrava/api

The public REST API (`/v1`), NestJS 12 on Express 5. Port 4000; Prometheus metrics on an internal
port (9464).

| | |
|---|---|
| **Status** | P5 in progress: HTTP foundation (P5-T01), authentication (P5-T02), access control (P5-T03), API keys (P5-T04), idempotency (P5-T05), rate limits (P5-T06), audit logging (P5-T07), organization, assets and destinations (P5-T08), customers and deposit addresses (P5-T09), deposits, outflows, balances and ledger entries (P5-T10), exceptions, the event log and indexer status (P5-T11), members, invitations and organization settings (P5-T12), the cross-tenant suite over every route (P5-T13) the typed client generated from the contract (P5-T14, `@centrava/sdk/api`) and the audit log endpoint (P5-T15): **P5 done** |
| **Guidelines** | [API guidelines](../../docs/api/api-guidelines.md) · [error catalogue](../../docs/api/errors.md) · [reference draft](../../docs/api/api-reference-draft.md) |
| **Reference** | http://localhost:4000/v1/reference (Scalar) · http://localhost:4000/v1/openapi.json |

## How a request is handled

1. **Security headers** (helmet): a deny-all Content-Security-Policy, `Cache-Control: no-store`,
   HSTS, `X-Frame-Options: DENY`.
2. **Request ID**: `Centrava-Request-Id: req_…` on every response and log line; a client's
   `X-Request-Id` is echoed and logged as `clientRequestId`.
3. **Body parser**: JSON only, at most 100 KB.
4. **Validation** (`src/http/request-validation.interceptor.ts`): params, query and body are parsed
   with the route's contract from `@centrava/schemas`; unknown fields are rejected.
5. **Handler**: mounted with `@Route(contract)`; reads input with `@Input()`.
6. **Response**: serialized through the contract's response schema (unlisted fields dropped).
7. **Errors** (`src/http/problem-details.filter.ts`): every error becomes an RFC 9457 problem
   document with a catalogue `code`; unexpected errors are `internal_error` with the stack in the
   log only.

## Authentication (`src/auth`)

Better Auth 1.7.31 is served under **`/v1/auth`** by `AuthController`, inside Nest, so these
requests get the same headers, request IDs, logging and body limit as every other route. Its
responses follow Better Auth's protocol (used by its client in the dashboard), not our problem
documents ([security architecture §1.1](../../docs/security/security-architecture.md)).

| File | What it holds |
|---|---|
| `better-auth.ts` | every Better Auth option, with the reason for each non-default choice |
| `auth-endpoints.ts` | the allow-list: any other path under `/v1/auth` answers 404 |
| `auth.controller.ts` | forwards allow-listed requests; sets the client address from the connection; forces "sign out other sessions" on password change |
| `rate-limit-store.ts` | Better Auth's rate-limit counters, one bounded store per instance |
| `email/` | `EmailSender`: SMTP when `SMTP_URL` is set (required in production), otherwise the log |
| `auth.module.ts` | wiring; Better Auth gets its own pool as `centrava_auth` (identity tables only) |

The flow from sign-up to creating an organization:

1. `POST /v1/auth/sign-up/email` `{ email, password, name }`: creates the user and sends the
   verification email (no session yet).
2. `GET /v1/auth/verify-email?token=…` (the link in the email): marks the address verified.
3. `POST /v1/auth/sign-in/email` `{ email, password }`: sets the `centrava.session_token` cookie
   (or asks for a TOTP code when 2FA is on).
4. `POST /v1/auth/organization/create` `{ name, slug }`: the creator becomes its `owner`.

`/readyz` checks the database on both pools (503 `service_unavailable` when it is down).

## Access control (`src/auth`)

Deny by default ([security architecture §2.1](../../docs/security/security-architecture.md)):

| File | What it holds |
|---|---|
| `access.ts` | `@Public(reason)`, `accessOf(handler)`, and `handlersWithoutAccess` used by the meta-test |
| `access.guard.ts` | the global guard: undeclared → 403; public → open; otherwise resolve the caller and check the contract's permission |
| `principal-resolver.ts` | API key or session (+ `Centrava-Environment`, `Centrava-Organization`) → `Principal` `{ orgId, environment, permissions, actor }` |
| `principal.ts` | the `Principal` type and `@CurrentPrincipal()` |
| `api-keys/api-key-format.ts` | key format, checksum, HMAC with the pepper |

API keys (`src/api-keys`): `POST /v1/api-keys` (secret returned once; sign-in within 10 minutes;
only permissions the member holds), `GET /v1/api-keys` (cursor pages), `POST
/v1/api-keys/{id}/revoke`. Each change writes its audit entry in the same transaction.

Organization, assets and destinations (`src/destinations`): `GET /v1/organization`, `GET
/v1/assets` (the catalogue of the server's network), `POST/GET/PATCH /v1/destinations`,
`PUT/DELETE /v1/destinations/{id}/assets/{asset}`. One API process serves one Stellar network
(`STELLAR_NETWORK`): testnet or local for the testnet environment; the other environment gets
`environment_disabled`. Registering asks the RPC servers in `STELLAR_RPC_URLS` (in order, each
checked against the network passphrase once) for the latest ledger, stored as
`watch_from_ledger`, and for the contract at the address (`RpcChainReader`; tests pass a
`FakeChainReader`). After the destination commits, `AppDatabase.afterCommit` runs the catch-up
check (migration 0019), which may request an audited replay.

Customers and deposit addresses (`src/customers`): `POST/GET/PATCH /v1/customers`,
`POST/GET /v1/deposit-addresses` (Idempotency-Key required) and `POST
/v1/deposit-addresses/{id}/disable`. Get-or-create: a handler returns `existing(body)` when it found
the object, and the request interceptor answers the contract's `response.existing` status (200)
instead of 201 (`src/http/response-status.ts`); the idempotency layer stores that status, so a
retry repeats it. Routing IDs come from `allocateRoutingId` (@centrava/stellar): random, redrawn
when the database reports the ID taken.

Deposits, outflows and the ledger (`src/movements`, `src/ledger`), read-only: `GET /v1/deposits`,
`/v1/deposits/{id}`, `/v1/outflows`, `/v1/outflows/{id}`, `/v1/balances`,
`/v1/customers/{id}/balances`, `/v1/ledger/entries` and `/v1/ledger/entries/{id}`. Filters are
plain query parameters, ranges are `name[gte]` / `name[lt]`. `expand[]` replaces an ID with the
object (`customer`, `journal_entry`) or adds `evidence`; expansions are checked against the
principal's permissions first and loaded for the whole page in one query each
(`movement-responses.ts`). Deposit and outflow objects are exactly the webhook snapshots the
processor writes (an integration test compares them).

Audit (`src/audit`): `AuditService` writes every entry. Mark a route `@Audited({ action, target,
metadata })` and its entry is written in the request's transaction (no entry, no change); call
`AuditService.record(tx, …)` when the entry depends on what happened. Actions and target types
are listed in `packages/schemas/src/audit/audit-actions.ts` (actions mirrored in
security-architecture §4); put public IDs, never database UUIDs, in metadata. Better Auth's 2FA
and session changes are recorded by its database hooks (`src/auth/auth-audit.ts`). Owners and
admins read the log with `GET /v1/audit-logs` (`src/audit/audit-logs.controller.ts`).
`ApiKeyUsageRecorder` sets `last_used_at` off the request path, at most once a minute.

A protected handler reads the caller with `@CurrentPrincipal()` and passes it to `tenantTx`, so
row-level security scopes every query to that organization and environment. `GET /v1/whoami`
returns what the credentials resolve to.

Idempotency (`src/http/idempotency.ts`): a protected POST with `Idempotency-Key` runs inside one
`sharedTenantTx`. The key's lock, the key row, every `tenantTx` the handler makes (they join as
savepoints) and the stored response commit together. So inside a handler, run `tenantTx` calls one
after another, never in `Promise.all`. A retry gets the stored response (`Idempotent-Replayed:
true`); a failed request leaves nothing, so its retry runs again.

Rate limits (`src/http/rate-limit`): the access guard takes a token per request from the caller's
bucket (API key or member), or the client address's bucket on public routes; failed
authentication drains a separate per-address bucket. Responses carry `RateLimit-Policy` /
`RateLimit`; a refusal is `429 rate_limited` with `Retry-After`. Set `TRUST_PROXY` behind a proxy.
Breached passwords are refused at sign-up, change and reset (`src/auth/password-breach.ts`).

A route-table test checks that every handler has a contract (or a stated reason not to, like the
HTML reference page) and that every contract in `ROUTES` is mounted once.

## Operations resources (`src/exceptions`, `src/events`, `src/indexer`)

- **Exceptions:** list and read (with `expand[]=trail`), and `PATCH` a status and/or a note.
  The row is locked; the trail row, the audit entry (`exception.status_changed`) and, when it
  closes, the `exception.resolved` event are written in the same transaction. Closed is final
  (`409 exception_closed`); notes are still allowed.
- **Event log:** the tenant's outbox events in the webhook envelope (`object: "event"`), for
  polling and filling webhook gaps.
- **Indexer status:** the network-wide aggregate from `indexer_status()` plus the RPC's latest
  ledger (`ChainReader.readLatestLedger`, cached 5 s so polling cannot multiply RPC calls).
  Resuming a stream is not an API action: see `pnpm db:resume-stream`.

## Members and invitations (`src/members`)

Our own endpoints, not Better Auth's: each change is one tenant transaction with its audit entry.
Owners only for the owner role; at least one owner (`last_owner`, also a database trigger); a
sign-in from the last 10 minutes to invite, change a role, remove someone or change the 2FA rule
(`src/auth/fresh-authentication.ts`). Invitation emails link to the dashboard's
`/invitations/inv_…` page; the invitee accepts through Better Auth, where
`src/auth/invitation-hooks.ts` checks that the inviter may still grant the role and audits
`member.joined`.

## Scripts

| Command | What it does |
|---|---|
| `pnpm dev` | watch mode with the root `.env` |
| `pnpm build` / `pnpm start` | compile to `dist/` / run it |
| `pnpm test` | unit and HTTP tests (Supertest against the real app setup) |
| `pnpm test:integration` | the real API with Better Auth against a throw-away PostgreSQL in Docker: sign-up → verify → sign-in → organization, sessions, password reset and change, 2FA, roles, log redaction |
