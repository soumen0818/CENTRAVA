# Technology Stack

> **Status:** Proposed · **Versions checked:** 2026-12-15 against the npm registry, crates.io,
> nodejs.org and Docker Hub.
> **Rule:** exact versions are pinned in lockfiles at Phase 1. Upgrades go through Renovate PRs.
> Stellar packages are never auto-merged.

## 1. Runtime and tooling

| Concern | Choice | Version (latest checked) | Why |
|---|---|---|---|
| JS runtime | **Node.js LTS** | 26.x ("Lithium", 26.15.0) | Active LTS; Next 16 needs ≥ 20.9, NestJS 12 ≥ 20 |
| Package manager | **pnpm** (workspaces) | 12.29.0 | fast, strict dependency isolation, good monorepo support (spec §13.1) |
| Monorepo tasks | **Turborepo** | 2.11.14 | cached, dependency-aware task graph; simple config |
| Language | **TypeScript** | **6.0.x (pinned)**; 7.0.2 is latest | NestJS CLI depends on `~6.0`, and Nest needs legacy decorators + `emitDecoratorMetadata`. Move to TS 7 when NestJS supports it officially (ADR-0014). |
| Lint + format | **Biome** | 2.6.11 | one fast tool for lint and format across the repo; fewer config files than ESLint + Prettier. Boundary rules via `dependency-cruiser` 18.9.1. |
| Unused code | knip | 6.56.0 | finds unused files, exports and dependencies |
| Git hooks | lefthook | 2.3.3 | fast, language-agnostic pre-commit (format, lint staged, gitleaks) |
| Commit format | Conventional Commits + commitlint | 21.3.0 | readable history, automated changelogs |
| Versioning | Changesets | 3.2.0 | per-package semver for published packages (SDK, stellar codec) |
| Library builds | tsup | 9.0.0 | ESM + CJS + `.d.ts` for published packages |

## 2. Backend

| Concern | Choice | Version | Why |
|---|---|---|---|
| API framework | **NestJS** (Express adapter) | 12.7.0 | modules, DI, guards, interceptors: structure for a growing infrastructure codebase (spec §10.1). Express adapter for maximum ecosystem compatibility (Better Auth handler, raw-body webhooks). |
| Validation / contracts | **Zod 4** + `nestjs-zod` | 4.6.7 / 5.6.0 | one schema → runtime validation, TS types, OpenAPI (ADR-0011). We use Zod instead of class-validator, so there is one validation system everywhere. |
| OpenAPI generation | `@nestjs/swagger` + `nestjs-zod` integration (fallback: `zod-openapi` 6.0.3) | 12.1.3 | code-first OpenAPI 3.1, committed and diffed in CI |
| API reference UI | Scalar (`@scalar/nestjs-api-reference`) | 1.2.49 | modern, readable reference; also embedded in the docs site |
| Auth | **Better Auth** (+ organization, two-factor plugins) | 1.7.30 | open-source, self-hosted, stores data in our Postgres (ADR-0009) |
| Database | **PostgreSQL** | min 17; develop on 18 (Docker `postgres:18`); 19 exists, adopt later | proven, relational, strong constraints, RLS (ADR-0006) |
| ORM / migrations | **Drizzle ORM** + drizzle-kit | 0.45.4 / 0.31.11 | SQL-like, explicit schema control; raw SQL migrations for triggers, RLS and constraints (spec §12.2) |
| DB driver | `pg` (node-postgres) | 8.23.1 | shared by Drizzle and pg-boss; one driver |
| Job queue | **pg-boss** | 12.42.1 | Postgres-native jobs (`SKIP LOCKED`), so no Redis is needed (ADR-0008) |
| IDs | UUIDv7 (`uuid`) + TypeID (`typeid-js`) | 14.0.3 / 1.2.0 | sortable, prefixed public IDs (ADR-0017) |
| Logging | **Pino** + `nestjs-pino` | 10.4.0 / 5.3.2 | fast structured JSON logs, redaction |
| Metrics | `prom-client` | 15.1.3 | Prometheus metrics for lag, throughput, errors |
| Tracing | OpenTelemetry Node SDK | 0.302.0 | vendor-neutral traces (`traceparent` end to end) |
| Error tracking | Sentry SDK (optional, off by default) | pin at P1 | useful in our cloud; self-hosters can use GlitchTip or nothing |

## 3. Stellar and contracts

| Concern | Choice | Version | Notes |
|---|---|---|---|
| JS SDK | `@stellar/stellar-sdk` | **17.5.0** (minimum 17.4.0 for W addresses) | bundles stellar-base, XDR, RPC client. Verified APIs: spec-review A2. |
| Contract SDK | `soroban-sdk` (Rust) | **30.0.0** | `MuxedAddress`, Protocol 30 |
| CLI | `stellar-cli` | ≥ 30.0.1 | build, deploy, local network (`stellar container start local`) |
| Contract libraries | OpenZeppelin Stellar Contracts | 0.8.0 needs soroban-sdk ^28 → **not yet compatible** (P0) | decision D-P3 at P3 (p0-report S6) |
| Rust toolchain | stable, pinned via `rust-toolchain.toml` | pin at P3 (P0 used 1.100.1) | target `wasm32v1-none` (used by `stellar contract build` 30.0.1, P0) |
| Contract testing | soroban-sdk `testutils`, `proptest`, `cargo-fuzz` | pin at P3 | |
| Local chain | Stellar Quickstart Docker image (via stellar-cli) | pin image digest at P1 | deterministic CI integration tests |

## 4. Frontend

| Concern | Choice | Version | Why |
|---|---|---|---|
| Framework | **Next.js** (App Router) | 16.5.1 | routing, layouts, server components for the shell, `next/font`, image optimisation |
| UI library | **React** | 19.3.1 | |
| Styling | **Tailwind CSS v4** | 4.3.5 | token-driven via `@theme`; no runtime CSS-in-JS |
| Components | **shadcn/ui** (copied into `packages/ui`) on Radix primitives | CLI at P7 | accessible primitives we own and restyle |
| Icons | Lucide (`lucide-react`) | 1.92.0 | spec §12.1 |
| Server state | TanStack Query | 5.108.7 | caching, retries, polling for live deposit status |
| Tables | TanStack Table | 9.3.1 | headless, server-side pagination and sorting *(v9 is new; confirm API at P7)* |
| Forms | React Hook Form + `@hookform/resolvers` (Zod) | 7.93.0 / 7.0.20 | shares Zod schemas with the API |
| URL state | nuqs | 2.10.3 | type-safe filters in the URL (shareable views) |
| Charts | Recharts | 3.11.3 | spec §12.1 |
| Docs site | **Fumadocs** | 16.20.6 | Next.js-native docs with MDX, search and OpenAPI pages |
| API client (web) | generated types from `openapi.json` (`@hey-api/openapi-ts` 0.99.0) | | single contract for web and SDK |

## 5. Testing and quality

| Concern | Choice | Version |
|---|---|---|
| Unit / integration | **Vitest** (with `unplugin-swc` for Nest decorator metadata) | 5.1.2 |
| Property-based tests | fast-check | 4.11.0 |
| Real Postgres in tests | Testcontainers (`@testcontainers/postgresql`) | 12.2.3 |
| E2E browser | Playwright (+ `@axe-core/playwright` for accessibility) | 1.66.0 |
| Webhook signature vectors | `standardwebhooks` (reference implementation, tests only) | 1.4.2 |
| Contract tests (API ↔ SDK) | OpenAPI snapshot diff + SDK tests against a running API | — |

## 6. Infrastructure

| Concern | Choice | Notes |
|---|---|---|
| Containers | Docker, multi-stage builds, distroless or slim Node base, non-root user | one image per app |
| Local orchestration | Docker Compose | Postgres + Stellar quickstart + apps |
| CI/CD | GitHub Actions | actions pinned by SHA; OIDC to cloud |
| Hosting (our cloud) | ⚑ decide at Phase 10 (spec-review D5): Fly.io / Railway / AWS ECS for services; Supabase / Neon / RDS for Postgres | keep portable: nothing provider-specific in code |
| Secrets | platform secret manager; KMS for the webhook-secret KEK | |

## 7. Deliberately not used (now)

| Not used | Reason | Revisit when |
|---|---|---|
| Redis / BullMQ | Postgres handles our job volume; one less service to run and self-host | sustained > ~1k jobs/s or rate-limit counters need sharing |
| Prisma (alongside Drizzle) | spec §12.2: do not use both | never |
| class-validator | Zod covers validation end to end | — |
| GraphQL | REST + OpenAPI is the industry norm for financial APIs | customer demand |
| Kubernetes | operational overhead | multi-service scale + team |
| Supabase-specific services (Auth, PostgREST, Realtime) | self-hosting portability | — (Supabase as a Postgres host is fine) |
