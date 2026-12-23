# @centrava/api

The public REST API (`/v1`), NestJS 12 on Express 5. Port 4000; Prometheus metrics on an internal
port (9464).

| | |
|---|---|
| **Status** | P5 in progress: HTTP foundation done (P5-T01); authentication, API keys and resources follow |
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

A route-table test checks that every handler has a contract (or a stated reason not to, like the
HTML reference page) and that every contract in `ROUTES` is mounted once.

## Scripts

| Command | What it does |
|---|---|
| `pnpm dev` | watch mode with the root `.env` |
| `pnpm build` / `pnpm start` | compile to `dist/` / run it |
| `pnpm test` | unit and HTTP tests (Supertest against the real app setup) |
