# Technology Stack

> **Status:** Accepted for the parts built in Phase 1 (runtime, tooling, NestJS/Next.js skeletons,
> observability, containers); the rest is Proposed until its phase. **Versions checked:** 2026-12-15
> against the npm registry, crates.io, nodejs.org and Docker Hub; Phase 1 pins verified 2026-12-16.
> **Rule:** exact versions are pinned in `pnpm-lock.yaml` and by image digest. Upgrades go through
> Renovate PRs ([`renovate.json`](../../renovate.json)). Stellar packages are never auto-merged.
>
> **Supply-chain policy (pnpm 12, `pnpm-workspace.yaml`):** `minimumReleaseAge: 1440` refuses any
> version published less than 24 hours ago (most malicious releases are caught and removed within
> hours); `blockExoticSubdeps` refuses dependencies from git URLs or tarballs; `allowBuilds` blocks
> install scripts unless listed. Because of the release-age rule, a few pins below are one patch
> behind the newest release on the day they were installed.

## 1. Runtime and tooling

| Concern | Choice | Version (latest checked) | Why |
|---|---|---|---|
| JS runtime | **Node.js LTS** | 26.x ("Lithium", 26.15.0) | Active LTS; Next 16 needs ≥ 20.9, NestJS 12 ≥ 20 |
| Package manager | **pnpm** (workspaces) | 12.29.0 | fast, strict dependency isolation, good monorepo support (spec §13.1) |
| Monorepo tasks | **Turborepo** | 2.11.14 (2.11.15 was < 24 h old at install) | cached, dependency-aware task graph; simple config |
| Language | **TypeScript** | **6.0.x (pinned)**; 7.0.2 is latest | NestJS CLI depends on `~6.0`, and Nest needs legacy decorators + `emitDecoratorMetadata`. Move to TS 7 when NestJS supports it officially (ADR-0014). |
| Lint + format | **Biome** | 2.6.11 | one fast tool for lint and format across the repo; fewer config files than ESLint + Prettier. Boundary rules via `dependency-cruiser` 18.9.1. |
| Unused code | knip | 6.56.0 | finds unused files, exports and dependencies |
| Git hooks | lefthook | 2.3.3 | fast, language-agnostic pre-commit (Biome on staged files, gitleaks) and commit-msg (commitlint) |
| Secret scanning | gitleaks | 8.30.1 (binary, checksum-verified) | pre-commit hook and CI; `.gitleaks.toml` adds Stellar secret seeds and allow-lists public strkeys |
| Commit format | Conventional Commits + commitlint | 21.3.0 | readable history, automated changelogs |
| Versioning | Changesets | 3.2.0 | per-package semver for published packages (SDK, stellar codec) |
| Library builds | tsdown (publish builds only; `tsc` inside the monorepo) | **0.23.11** | ESM only + bundled `.d.ts` for published packages (ADR-0018: tsup is no longer actively maintained). `@centrava/sdk` needs no bundler: plain `tsc` (ADR-0019) |

## 2. Backend

| Concern | Choice | Version | Why |
|---|---|---|---|
| API framework | **NestJS** (Express adapter), CLI 12.0.15 | **12.6.3** (12.7.0 was < 24 h old at install) | modules, DI, guards, interceptors: structure for a growing infrastructure codebase (spec §10.1). Express adapter for maximum ecosystem compatibility (Better Auth handler, raw-body webhooks). |
| Validation / contracts | **Zod 4** + our own `@Route(contract)` decorator and validation interceptor | 4.6.7 | one schema → runtime validation, TS types, OpenAPI (ADR-0011). We use Zod instead of class-validator, so there is one validation system everywhere. `nestjs-zod` 5.6.0 supports only NestJS 10–11 (V58), so the API reads route contracts from `packages/schemas` itself (about 150 lines). |
| OpenAPI generation | `zod-openapi` | 6.0.3 | code-first OpenAPI 3.1 from the route contracts, committed (`packages/schemas/openapi.json`) and checked in CI. `@nestjs/swagger` is not used: it is built around class metadata. Test-only: `@seriousme/openapi-schema-validator` 2.12.0 checks the document against the official OpenAPI 3.1 schema |
| API reference UI | Scalar (`@scalar/api-reference` standalone build, served from jsDelivr) | 1.89.0 | modern, readable reference at `/v1/reference`. Pinned to one version with Subresource Integrity, telemetry and the AI agent off, and a page policy that allows network requests only to the API itself (V58). No npm dependency. |
| HTTP security headers | `helmet` | 9.0.0 | standard headers; the API's Content-Security-Policy denies everything (JSON responses) |
| Auth | **Better Auth** (+ organization, two-factor plugins, Drizzle adapter) | 1.7.31 | open-source, self-hosted, stores data in our Postgres (ADR-0009). Served under `/v1/auth` inside Nest, allow-listed endpoints only, with its own database role `centrava_auth` (V59) |
| Email | `nodemailer` (SMTP) | 10.6.10 | verification and password-reset email through any SMTP provider (`SMTP_URL`), so self-hosters are not tied to one vendor. 11.x was less than a few days old at install. Development writes emails to the log |
| Database | **PostgreSQL** | min 17; develop on 18 (Docker `postgres:18`); 19 exists, adopt later | proven, relational, strong constraints, RLS (ADR-0006) |
| ORM / migrations | **Drizzle ORM** + drizzle-kit | 0.45.4 / 0.31.11 | SQL-like, explicit schema control; raw SQL migrations for triggers, RLS and constraints (spec §12.2). Stable 0.45 line chosen over the 1.0 release candidates; migrations run through our guarded runner (V29) |
| DB driver | `pg` (node-postgres) | 8.23.1 | shared by Drizzle and pg-boss; one driver |
| Job queue | **pg-boss** | 12.42.1 | Postgres-native jobs (`SKIP LOCKED`), so no Redis is needed (ADR-0008) |
| IDs | UUIDv7 (`uuid`) + TypeID (own implementation in `@centrava/core`) | 14.0.3 | sortable, prefixed public IDs (ADR-0017). TypeID is implemented from spec v0.3.0 and tested against its official vectors instead of using `typeid-js` 1.2.0, which has had no release since 2025-02 and depends on `uuid` ^10 (P2-T01). |
| Logging | **Pino** + `nestjs-pino` | 10.4.0 / 5.3.2 | fast structured JSON logs, redaction; stdout written **synchronously** (`logDestination()`), so the last lines before an exit are not lost (V48) |
| Metrics | `prom-client` | 15.1.3 | Prometheus metrics for lag, throughput, errors |
| Tracing | OpenTelemetry Node SDK | 0.302.0 | vendor-neutral traces: one span per API request, `traceparent` in and out |
| Error tracking | Sentry SDK (optional, off by default) | pin at P1 | useful in our cloud; self-hosters can use GlitchTip or nothing |

## 3. Stellar and contracts

| Concern | Choice | Version | Notes |
|---|---|---|---|
| JS SDK | `@stellar/stellar-sdk` | **17.5.0** (minimum 17.4.0 for W addresses) | bundles stellar-base, XDR, RPC client. Verified APIs: spec-review A2. |
| Contract SDK | `soroban-sdk` (Rust) | **30.0.0** | `MuxedAddress`, Protocol 30 |
| CLI | `stellar-cli` | ≥ 30.0.1 (CI: 30.0.1, archive checksum verified) | build, deploy, local network (`stellar container start local`) |
| Contract libraries | none (own minimal role and pause logic) | OpenZeppelin Stellar Contracts 0.8.0 still needs soroban-sdk ^28 (re-checked 2026-12-22) | **D-P3 decided:** hand-written roles and pause with the full test suite; switch when OZ supports sdk 30 (V44) |
| Rust toolchain | pinned in `contracts/rust-toolchain.toml` | **1.100.1** (+ `wasm32v1-none`, clippy, rustfmt) | Wasm only through `stellar contract build` (soroban-sdk 30 refuses plain cargo, V44) |
| Contract testing | soroban-sdk `testutils`, `proptest` | proptest **1.12.0**; `cargo-fuzz` before mainnet | `pnpm contracts:test` |
| Local chain | Stellar Quickstart Docker image | `stellar/quickstart` pinned by digest (core v30.0.0, RPC v30.0.1, Protocol 30; V25) | `pnpm dev:infra`; `--local --enable core,rpc` (no Horizon); deterministic CI integration tests |

## 4. Frontend

| Concern | Choice | Version | Why |
|---|---|---|---|
| Framework | **Next.js** (App Router) | 16.5.1 | routing, layouts, server components for the shell, `next/font`, image optimisation |
| UI library | **React** | 19.3.1 | |
| Styling | **Tailwind CSS v4** (`@tailwindcss/turbopack` loader) | 4.3.5 | token-driven via `@theme` in `@centrava/ui/theme.css`; no runtime CSS-in-JS |
| Fonts | Geist + Geist Mono via `next/font/local` (`@fontsource-variable/geist`, `@fontsource-variable/geist-mono`, OFL) | 5.3.1 / 5.3.1 | self-hosted variable fonts; no requests to Google at build or run time |
| Components | **shadcn/ui** patterns (adapted by hand into `packages/ui/src/primitives`, MIT) on Radix primitives (`radix-ui`) + `class-variance-authority`, `clsx`, `tailwind-merge` (taught our theme's class names) | radix-ui 1.9.1 · cva 0.7.1 · clsx 2.1.1 · tailwind-merge 3.7.3 | accessible primitives we own and restyle; no shadcn CLI (it would rewrite app config) |
| Icons | Lucide (`lucide-react`) | 1.96.0 | spec §12.1; 1.x names (`TriangleExclamationPoint`, `CircleQuestionMark`) |
| Component tests | Vitest + jsdom + Testing Library (`@testing-library/react`, `user-event`) | jsdom 31.3.0 · RTL 16.3.3 · user-event 14.6.15 | keyboard, focus and clipboard behaviour in `packages/ui` |
| Server state | TanStack Query | 5.108.7 | caching, retries, polling for live deposit status |
| Tables | our own `DataTable` (a plain `<table>`) | | the API filters, orders and pages, so a table library would have nothing to do. TanStack Table (9.3.1) if sorting or column choice in the browser is ever needed |
| QR codes | `uqr` | 0.1.3 | MIT, no dependencies; gives the modules, we draw the SVG |
| Forms | React Hook Form + `@hookform/resolvers` (Zod) | 7.93.0 / 7.0.20 | shares Zod schemas with the API; not installed yet: the sign-up and setup forms are small enough for plain React |
| URL state | nuqs | 2.10.3 | type-safe filters in the URL (shareable views) |
| Charts | our own bar chart (`deposit-chart.tsx`) | | plain elements, no library: one bar chart needs none. Recharts (3.11.3, spec §12.1) if a chart ever needs more |
| Docs site | **Fumadocs** (MIT) | core and ui 17.0.5, mdx 16.1.6, openapi 13.0.2 | Next.js-native docs with MDX, search on our own server and OpenAPI pages (V88) |
| API client (web + SDK) | client generated from `openapi.json` (`@hey-api/openapi-ts` 0.99.0, fetch client bundled, in `@centrava/sdk/api`) | | single contract for web and SDK; zero runtime dependencies |

## 5. Testing and quality

| Concern | Choice | Version |
|---|---|---|
| Unit / integration | **Vitest** (with `unplugin-swc` 2.0.0 + `@swc/core` 1.16.30 for Nest decorator metadata) | 5.1.2 |
| Property-based tests | fast-check | 4.11.0 |
| Real Postgres in tests | Testcontainers (`@testcontainers/postgresql`) | 12.2.2 (12.2.3 was younger than the 24 h release-age rule at install time) |
| E2E browser | Playwright (+ `@axe-core/playwright` for accessibility) | 1.66.0 |
| Webhook signature vectors | `standardwebhooks` (reference implementation, tests only: devDependency of `packages/core` and `packages/sdk`) | 1.4.2 |
| Contract tests (API ↔ SDK) | OpenAPI snapshot diff + SDK tests against a running API (`apps/api/test/integration/sdk.test.ts`) | — |

## 6. Infrastructure

| Concern | Choice | Notes |
|---|---|---|
| Containers | Docker, multi-stage builds, `node:26.15.0-trixie-slim` pinned by digest, non-root user, root-owned read-only app files | one image per app ([infra/](../../infra/README.md)); Nest apps via `pnpm deploy --prod`, Next apps via `output: "standalone"` |
| Local orchestration | Docker Compose | `postgres:18` + Stellar quickstart, both pinned by digest, health-checked, bound to 127.0.0.1 ([compose file](../../infra/compose/docker-compose.yml)) |
| CI/CD | GitHub Actions | actions pinned by commit SHA; least-privilege permissions; CI, CodeQL, Scorecard, DCO workflows ([`.github/workflows/`](../../.github/workflows)); OIDC to cloud later |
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
