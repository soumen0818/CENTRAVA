# Repository Structure

> **Status:** Proposed · **Related:** ADR-0002 (monorepo), spec §13 (adapted, see spec-review B11)

## 1. Layout

```
centrava/
├── apps/
│   ├── api/                         # NestJS REST API (+ Better Auth mounted at /v1/auth)
│   │   └── src/
│   │       ├── main.ts              # bootstrap (Pino, OTel, helmet, validation, OpenAPI)
│   │       ├── app.module.ts
│   │       ├── common/              # guards (auth, permission), interceptors, filters (RFC 9457), pipes, decorators
│   │       ├── auth/                # Better Auth integration, session + API-key principals
│   │       ├── organizations/  members/  api-keys/  audit/
│   │       ├── destinations/  assets/  customers/  deposit-addresses/
│   │       ├── deposits/  outflows/  balances/  ledger/
│   │       ├── reconciliation/  exceptions/  events/  webhook-endpoints/
│   │       ├── indexer-status/
│   │       └── health/
│   ├── indexer/                     # chain ingestion + processing (one active ingester per stream)
│   │   └── src/
│   │       ├── main.ts
│   │       ├── streams/             # stream manager, leases, cursor handling, gap/reset detection
│   │       ├── ingest/              # Stage 1 (TX1)
│   │       ├── process/             # Stage 2 (TX2): validate, attribute, post, outbox
│   │       ├── replay/
│   │       └── health/              # /healthz, /readyz, /metrics
│   ├── worker/                      # outbox fan-out, webhook delivery, reconciliation jobs, housekeeping
│   │   └── src/
│   │       ├── main.ts
│   │       ├── webhooks/            # fanout/, dispatch/, http/safe-fetch.ts, retry/ (signing: @centrava/core/webhooks)
│   │       ├── reconciliation/
│   │       └── housekeeping/        # idempotency-key expiry, attempt pruning
│   ├── web/                         # Next.js dashboard
│   │   ├── app/                     # routes, see design/ux-and-information-architecture.md §2
│   │   ├── components/              # app-specific composites
│   │   ├── features/                # deposits/, customers/, … (queries, tables, forms per feature)
│   │   ├── lib/                     # api client, auth client, env, formatting
│   │   └── styles/                  # tokens.css (imports packages/ui theme)
│   └── docs/                        # Fumadocs public documentation + API reference
├── packages/
│   ├── core/                        # ids (TypeID), money (bigint helpers), Result, error base classes, env parsing, webhook signing
│   ├── schemas/                     # Zod API contracts + error catalogue → openapi.json
│   ├── db/                          # Drizzle schema, SQL migrations, seeds, tx helper (sets RLS context), test utils
│   ├── ledger/                      # pure double-entry domain + reconciliation math
│   ├── stellar/                     # strkey codec, routing strategies, event decoders (versioned), ChainSource impls, fixtures
│   ├── observability/               # logger factory, metrics registry, OTel setup, redaction config
│   ├── ui/                          # design tokens, shadcn-based components, domain components, status vocabulary
│   ├── sdk/                         # @centrava/sdk (public, standalone, Apache-2.0)
│   └── config/                      # shared tsconfig bases, biome config, vitest presets
├── contracts/
│   ├── Cargo.toml  Cargo.lock       # Cargo workspace (soroban-sdk =30.0.0)
│   ├── rust-toolchain.toml          # Rust 1.100.1 + wasm32v1-none, clippy, rustfmt
│   ├── rustfmt.toml
│   └── centrava-vault/
│       ├── src/                     # lib.rs, errors.rs, events.rs, storage.rs, test.rs, test_properties.rs
│       └── README.md                # deployment + key-custody guidance, "unaudited" notice
├── examples/
│   └── merchant-node/               # sample merchant backend (Express) using @centrava/sdk
├── spikes/
│   └── p0-protocol-proof/           # Phase 0 throwaway scripts (kept for history, not built in CI)
├── infra/
│   ├── docker/                      # Dockerfiles per app
│   └── compose/                     # docker-compose.yml (dev), docker-compose.selfhost.yml, docker-compose.tunnel.yml
├── scripts/                         # dev utilities (seed, testnet-fund, openapi-diff)
├── docs/                            # this documentation
├── .github/
│   ├── workflows/                   # ci.yml (incl. the "Contracts (Rust)" job), codeql.yml, scorecard.yml, dco.yml
│   ├── ISSUE_TEMPLATE/  PULL_REQUEST_TEMPLATE.md  CODEOWNERS  dependabot-or-renovate config
├── CLAUDE.md                        # agent instructions (root)
├── README.md  LICENSE  CONTRIBUTING.md  CODE_OF_CONDUCT.md  SECURITY.md  CHANGELOG.md
├── package.json  pnpm-workspace.yaml  turbo.json  biome.json  .nvmrc  .env.example  .gitignore
└── lefthook.yml
```

## 2. Module boundaries (enforced by dependency-cruiser in CI)

```
apps/*        → may import packages/*            (never another app)
packages/sdk  → imports nothing internal          (published standalone; client generated from openapi.json)
packages/core → imports nothing internal
packages/ledger → core                            (no db, no I/O)
packages/stellar → core                           (+ @stellar/stellar-sdk)
packages/schemas → core
packages/db   → core, ledger (types and its pure checks)
packages/ui   → core (formatting)                 (never db, stellar, or node-only modules)
examples/*    → sdk                               (what a customer could write; nothing imports them)
apps/web      → ui, schemas (types), core, sdk    (never db, ledger, stellar server code; only its
                                                   browser tests in e2e/ may use db and stellar)
```

Within NestJS apps: feature modules communicate through their exported services, never by
importing another module's repository directly. Cross-cutting concerns live in `common/`.

## 3. Naming

- Packages: `@centrava/<name>` (internal ones are `"private": true`).
- Files: `kebab-case.ts`; React components `PascalCase.tsx` inside `kebab-case` folders.
- Tests next to code: `foo.ts` + `foo.test.ts`; integration tests in `test/integration/`; e2e in
  `apps/web/e2e/`.

## 4. Turborepo pipeline

`build` (depends on `^build`), `typecheck`, `lint`, `test` (unit), `test:integration` (needs
Docker), `test:e2e`, `db:generate`, `openapi:generate`, `dev` (persistent, not cached).
Remote caching is optional (self-hostable cache or Vercel remote cache).
