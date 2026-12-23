# @centrava/schemas

The API contract: Zod route contracts, the error catalogue, and the OpenAPI document generated from
them ([ADR-0011](../../docs/decisions/0011-rest-api-zod-code-first-openapi.md)).

| | |
|---|---|
| **Status** | In use since P5-T01. Routes are added with each P5 task. |
| **May import** | core ([module boundaries](../../docs/engineering/repository-structure.md#2-module-boundaries-enforced-by-dependency-cruiser-in-ci)) |
| **Visibility** | internal (`private: true`) |

## What is here

| Path | What it holds |
|---|---|
| `src/contract/route.ts` | `defineRoute()`: one endpoint described once (method, path, request and response schemas, error codes); `RouteInput` / `RouteOutput` types for handlers |
| `RouteContract.idempotency`, `routeIdempotency()` | `Idempotency-Key` per route: optional on protected POST routes by default, `"required"`, or `{ unsupported: reason }`; drives the API, the OpenAPI header parameter and the error codes |
| `src/contract/common.ts` | shared building blocks: `publicId(prefix)`, `timestamp`, `paginationQuery(prefix)` (`limit` 1–100, default 25; `starting_after`) and `listOf(item)` (the `{object: "list", data, has_more, next_cursor}` page) |
| `src/routes/` | every route of the public API; `ROUTES` is the list the server must mount and the document lists |
| `src/access/permissions.ts` | permissions, roles, what each role and API keys may hold (security-architecture §2.3), key presets |
| `src/errors/catalogue.ts` | every error `code` with its HTTP status, title and description |
| `src/errors/problem.ts` | the RFC 9457 problem document schema and field error codes |
| `src/errors/field-errors.ts` | Zod issues → stable field errors (never echoing rejected values) |
| `src/openapi/document.ts` | builds the OpenAPI 3.1 document with `zod-openapi` |
| `openapi.json` | the generated document (committed) |

## Adding an endpoint

1. Write the contract with `defineRoute` in `src/routes/<area>.ts`. Request objects must be
   `z.strictObject` (a test walks every contract). Give fields descriptions and examples. Set
   `access`: `{ permission: "…" }` (one permission from `src/access/permissions.ts`) or, rarely,
   `{ public: "why" }`.
2. Add it to `ROUTES` (and its tag to `ROUTE_TAGS` if new).
3. In `apps/api`, mount the handler with `@Route(contract)` and read input with `@Input()`.
4. Run `pnpm api:contract` and commit `openapi.json` and `docs/api/errors.md`.

## Scripts

| Command | What it does |
|---|---|
| `pnpm build` | compiles `src/` to `dist/` (ESM + type declarations) |
| `pnpm contract` | writes `openapi.json` and `docs/api/errors.md` (root: `pnpm api:contract`); `--check` fails if they are out of date |
| `pnpm typecheck` | type-checks sources and tests |
| `pnpm test` | unit tests, including validation against the official OpenAPI 3.1 schema and a check that `openapi.json` is current |
