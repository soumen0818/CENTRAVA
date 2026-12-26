<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/brand/centrava-logo-color-on-dark.svg">
  <img src="apps/web/public/brand/centrava-logo-color.svg" alt="Centrava" height="56">
</picture>

# Centrava

**The infrastructure behind every transaction.**

Centrava is a **deposit intelligence and reconciliation platform** for businesses that receive
blockchain payments, starting with [Stellar](https://stellar.org). It turns raw on-chain transfers
into deposits that are **attributed** to the right customer, **recorded** exactly once in a
double-entry ledger, **notified** to the business's systems, and **reconciled** against the funds
actually held on-chain.

> [!IMPORTANT]
> **Project status: early development, testnet only.** Deposits, the ledger, webhooks,
> reconciliation and the dashboard work, and each feature promised for the MVP has
> [evidence behind it](docs/product/mvp-acceptance.md). Nothing is hosted or published yet: everything, the SDK
> included, runs from this repository. Nothing here is production-ready, audited or certified.
> Centrava never holds customer funds or keys that move funds.

---

## Contents

1. [The problem](#1-the-problem)
2. [What Centrava does](#2-what-centrava-does)
3. [How it is different](#3-how-it-is-different)
4. [Key ideas in two minutes](#4-key-ideas-in-two-minutes)
5. [Architecture](#5-architecture)
6. [Technology](#6-technology)
7. [Project status and roadmap](#7-project-status-and-roadmap)
8. [Repository structure](#8-repository-structure)
9. [Getting started](#9-getting-started)
10. [Documentation](#10-documentation)
11. [Security and safety principles](#11-security-and-safety-principles)
12. [Contributing and license](#12-contributing-and-license)

---

## 1. The problem

Imagine a company, *PayX*, that lets 10,000 customers deposit USDC on Stellar. All the money
lands in one place. Every time a payment arrives, PayX must answer:

- **Whose money is this?** Which of the 10,000 customers sent it?
- **Did we already count it?** A watcher that crashes and restarts must never credit it twice.
- **Does our system know?** The app must update the customer's balance and notify them.
- **Do the numbers match?** "What we owe customers" must equal "what we hold on-chain", every day.
- **What about mistakes?** A forgotten memo, a wrong token, a payment from an unknown sender:
  someone has to investigate and fix it, with an audit trail.

Almost every business that accepts crypto deposits rebuilds this machinery itself. It is easy to
build badly and hard to build correctly. Mistakes mean double credits, lost deposits, support
tickets and failed audits.

## 2. What Centrava does

Centrava handles the full lifecycle of a deposit:

```mermaid
flowchart LR
    R[Route] --> D[Detect] --> V[Verify] --> A[Attribute] --> L[Record] --> N[Notify] --> C[Reconcile] --> I[Investigate]
```

| Step | What happens | Example |
|---|---|---|
| **Route** | Each customer gets their own deposit address, all pointing to the business's single vault | customer #7771… gets `WBUX…GE` |
| **Detect** | The indexer reads Stellar events continuously, without gaps or duplicates | a transfer of 100 USDC appears on-chain |
| **Verify** | Only genuine tokens from an allow-list are accepted; fake tokens are rejected | a look-alike "USDC" contract is ignored |
| **Attribute** | The routing ID inside the address identifies the customer | ID `7771…` → customer *Alice* |
| **Record** | A double-entry ledger records it exactly once, immutably | vault holdings +100, Alice's balance +100 |
| **Notify** | A signed webhook tells the business's app | `deposit.credited` sent to PayX |
| **Reconcile** | Ledger totals are compared with on-chain balances | 1,250,000 owed = 1,250,000 held ✅ |
| **Investigate** | Anything that does not fit becomes an exception for a human | memo missing → "unmatched deposit" queue |

## 3. How it is different

- **Non-custodial by design.** The business deploys and owns its vault and keys. Centrava only
  watches, records and reconciles. If Centrava were compromised, attackers could not move funds.
- **Built on Stellar's newest primitives.** It uses [CAP-84](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0084.md)
  muxed contract addresses (`W…`, live since Protocol 30): one vault, one address per customer,
  no contract per customer. Thanks to [CAP-67](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0067.md)
  unified events, the same engine also supports classic `M…` addresses and memos, so customers
  depositing from exchanges are not left out.
- **Accounting-grade correctness.** It uses a strict double-entry, append-only ledger with
  integer amounts only (no floating point). Database constraints make processing idempotent.
  Corrections are new entries, never edits.
- **Reconciliation and exceptions are first-class.** They are core features, not reports bolted
  on later.
- **Honest and open.** Every claim about Stellar is verified on testnet and recorded with a
  source and date. The code is open source; see [§12](#12-contributing-and-license).

## 4. Key ideas in two minutes

| Term | Plain meaning |
|---|---|
| **Vault** | A small smart contract owned by the business. It holds all deposits. |
| **W address** | A vault address plus a customer number, encoded as one string (`W…`). Money sent there lands in the vault, and the customer number travels with it. |
| **M address / memo** | Older ways to attach a customer number to a payment. Needed because exchanges cannot yet send to W addresses. |
| **Routing ID** | The customer number inside a W/M address or memo. Centrava uses **random 63-bit IDs**, so a typo almost never matches another real customer. |
| **SAC** | Stellar Asset Contract: the official smart-contract form of a token such as USDC. Centrava trusts only SAC IDs it derives itself. |
| **Double-entry ledger** | Every movement is written twice (where it came from and where it went), so the books always balance. |
| **Reconciliation** | Proving that the ledger matches what the blockchain says the vault holds. |
| **Suspense** | A holding account for deposits that cannot be matched yet. Nothing is lost; a human assigns it later. |

More: [glossary](docs/product/glossary.md) and [concepts explained](docs/learning/concepts-explained.md).

## 5. Architecture

```mermaid
flowchart TB
    subgraph Business["Business (customer of Centrava)"]
        APP[Business app / backend]
        VAULT[(Vault contract<br/>owned by the business)]
    end
    subgraph Stellar["Stellar network"]
        RPC[Stellar RPC]
    end
    subgraph Centrava
        IDX[Indexer<br/>detect · verify · attribute · record]
        API[REST API]
        WRK[Worker<br/>webhooks · reconciliation]
        WEB[Dashboard]
        DB[(PostgreSQL<br/>ledger · events · audit)]
    end
    VAULT -. events .-> RPC
    RPC --> IDX
    IDX --> DB
    API --> DB
    WRK --> DB
    WEB --> API
    WRK -- signed webhooks --> APP
    APP -- API calls --> API
```

| Component | Responsibility |
|---|---|
| **Indexer** | Reads Stellar events in two stages: (1) store raw events and the cursor together; (2) process them idempotently into deposits and ledger entries. |
| **API** | REST `/v1` for customers, deposit addresses, deposits, balances, ledger, reconciliation and webhooks. Multi-tenant, with row-level security. |
| **Worker** | Delivers signed webhooks ([Standard Webhooks](https://www.standardwebhooks.com/)) with retries; runs reconciliation jobs. |
| **Dashboard** | Operations console: deposits, customers, exceptions, reconciliation, API keys, audit log. |
| **PostgreSQL** | The single source of truth: ledger, raw events, jobs (no Redis in the MVP). |
| **Vault template** | Open-source Soroban contract that businesses deploy with their own keys. |

Details: [architecture overview](docs/architecture/overview.md).

## 6. Technology

| Area | Choice |
|---|---|
| Language | TypeScript 6 (strict), Rust for smart contracts |
| Backend | NestJS 12, PostgreSQL 18, Drizzle ORM, pg-boss (Postgres-backed jobs) |
| Frontend | Next.js 16, React 19, Tailwind CSS 4, TanStack Query |
| Auth | Better Auth (self-hosted) |
| API | REST, Zod-first OpenAPI, RFC 9457 errors, TypeID identifiers |
| Blockchain | `@stellar/stellar-sdk` 17.5.0, `soroban-sdk` 30.0.0, `stellar-cli` ≥ 30.0.1 |
| Observability | Pino JSON logs (secrets redacted), Prometheus metrics, a trace ID per request, OpenTelemetry spans of the API (optional) |
| Tooling | pnpm 12, Turborepo, Biome, dependency-cruiser, knip, Vitest, Playwright, Testcontainers |
| Infrastructure | Docker (multi-stage, non-root images), Docker Compose, GitHub Actions, Renovate |

Every choice, pinned version and reason: [tech stack](docs/engineering/tech-stack.md) and the
[architecture decision records](docs/decisions/index.md).

## 7. Project status and roadmap

| Phase | Goal | Status |
|---|---|---|
| **P0** | Protocol proof on Stellar Testnet (GO / NO-GO) | ✅ Done ([report](docs/research/p0-report.md)) |
| **P1** | Repository foundation (monorepo, CI, tooling) | ✅ Done ([PR #1](https://github.com/soumen0818/CENTRAVA/pull/1)) |
| **P2** | Core domain: IDs, money, database, ledger | ✅ Done |
| **P3** | Stellar layer: codec, event decoder, vault template | ✅ Done |
| **P4** | Indexer | ✅ Done |
| **P5** | API | ✅ Done (HTTP foundation, authentication, access control, API keys, idempotency, rate limits, the audit log and its read endpoint, organization, assets, destinations, customers, deposit addresses, read endpoints for deposits, outflows, balances and the ledger, exceptions with their status workflow, the event log, indexer status, members, invitations and organization settings, a cross-tenant test suite over every endpoint, and a typed API client generated from the OpenAPI document for the dashboard and SDK) |
| **P6** | Webhooks and event log | ✅ Done (webhook endpoint management with secrets shown once and stored encrypted, rotation with an overlap, test pings; Standard Webhooks signing checked against the reference library; SSRF-safe sending proven by a bypass suite; the worker fans each event out to exactly one delivery per subscribed endpoint and delivers it, signed, with retries over about 27 hours, dead letters and auto-disable on 410 raising exceptions; a delivery log with manual retry, one delivery or an endpoint's failures in bulk; scheduled housekeeping jobs on pg-boss; proven end to end on a local network: a payment becomes a signed webhook that the Standard Webhooks reference library verifies) |
| **P7** | Dashboard | ✅ Done (design tokens for light and dark themes, checked against WCAG AA by tests; a theme switcher with no flash; self-hosted fonts; the component library: accessible primitives and the domain components for statuses, exact amounts, addresses and hashes, once-only secrets, confirmations, permissions and empty/error/stale states, with a `/dev/ui` gallery; the app shell: sign-in, organization and environment in the URL, permission-aware navigation, a permanent testnet banner, a ⌘K menu that jumps to a pasted ID, hash or address, and indexer health; sign-up, password reset, invitations and a setup guide to the first credited deposit, proven by a browser test on a local network; the operations pages: overview, deposits and outflows with shareable filters, each deposit's history, ledger entry, webhook deliveries and on-chain evidence, customers with deposit addresses and QR codes, and balances; the developer pages: a quick start that ticks itself, API keys shown once, destinations and their accepted assets, webhook endpoints with test events, a delivery log and retries, and the event log; the settings pages: organization, members and invitations, two-factor authentication, sessions, password and the audit log; automated WCAG 2.2 AA checks of every page in both themes, and keyboard-only tests of the main flows) |
| **P8** | Reconciliation and exception workflows | ✅ Done (on-chain balance reader: the exact balance of a vault at a known ledger; the reconciliation job: compares every vault with the ledger, and reports each difference as an exception and a webhook; the API to start runs and read their results; exceptions that stay manageable: a flood of tiny payments becomes one collective exception, and organizations are told when the indexer stops or a payment of theirs could not be processed; the dashboard pages: start a reconciliation, see each difference in plain words with links to the payments behind it, and work through a queue of exceptions with notes, a history and actions by role) |
| **P9** | SDK, documentation site, sample app | ✅ Done (the [TypeScript SDK](packages/sdk/README.md) with typed resources, automatic paging, safe retries, exact money helpers and webhook verification, tested against the real API; not yet on npm; the [documentation site](apps/docs/README.md): concepts, guides, a quick start whose commands are tested, the API reference and the error catalogue; the [example shop](examples/merchant-node/README.md), a small Express app that uses only the SDK, tested against the whole system; a "Send test deposit" button that makes a real payment on the test network; the quick start [tested on an empty computer](docs/research/fresh-developer-test.md): under 9 minutes to a credited deposit, plus reading time) |
| **P10** | Hardening and **Testnet MVP** release | In progress (done: the [reliability suite](docs/engineering/testing-strategy.md#25-reliability-spec-175), every night in CI: the RPC and the database fail in every way we could list, and the books must still be exact; and the [speed check](docs/engineering/testing-strategy.md#26-performance-prd-nfr-3): with 50,000 customers and 100,000 past deposits, 95 of 100 payments were credited within 2.1 s of the ledger closing on a simulated network); and our own [security review](docs/security/asvs-l2-review.md) against OWASP ASVS 5.0 level 2, which is not an independent audit; and [self-hosting](apps/docs/content/docs/self-hosting.mdx) on one server with one script, installed, broken and restored on clean machines every night; [monitoring](docs/operations/observability-and-runbooks.md#3-alerts) with 24 tested alerts and dashboards; and [every MVP promise checked](docs/product/mvp-acceptance.md), with evidence and a recorded demo. Next: hosting, then the release |
| **P11** | Beta: M addresses and memos, pilots | Planned |
| **P12** | Mainnet readiness gate | Planned |

**What Phase 0 proved on testnet:**
- Deposits to W addresses were attributed to the correct customer 5/5 times, including random and
  maximum-size IDs.
- Memo and M-address payments decode through the same engine (7/7).
- Failed transactions produce no deposit events.
- A **fake-token attack** was detected and rejected.
- The vault's balance matched its event history exactly.

**What Phase 1 built:**
- A pnpm + Turborepo monorepo: five apps (api, indexer, worker, web, docs) and nine packages, all
  building, type-checked and tested.
- Startup checks: every service refuses to start with a missing, malformed or placeholder secret,
  and with a Stellar passphrase that does not match its network.
- Structured logs with secret redaction and request IDs, Prometheus metrics, optional tracing.
- One-command local infrastructure: PostgreSQL 18 and a private Stellar network (Protocol 30).
- Hardened Docker images, and CI with lint, module-boundary rules, secret scanning, CodeQL,
  OpenSSF Scorecard, commit-message and DCO checks.

**What Phase 2 built:**
- Typed public IDs (`cus_01h…`, TypeID over UUIDv7) and exact integer money amounts (no floats,
  no rounding), tested against the official TypeID vectors and with property-based tests.
- Database foundation: fixed database roles, tenant isolation by row-level security that
  **fails closed** (no tenant context means the query errors), and a guarded migration runner
  (lock, tamper check). Proven by integration tests against a real PostgreSQL in Docker.
- First business tables: organizations, assets, destinations, asset allow-list, customers and
  deposit addresses. The database itself rejects cross-tenant references, reused routing IDs and
  unverified tokens on an allow-list.
- Blockchain tables: raw events as evidence, deposits and outflows. One event can create a deposit
  only once, only for an allow-listed asset, and only for the customer who owns the paid address.
- Double-entry ledger tables: PostgreSQL refuses any entry that does not balance to zero, and
  nobody, not even the database owner, can edit, delete or extend an entry.
- Platform tables: exceptions, reconciliation results, API keys, webhooks, idempotency keys and an
  append-only audit log. No service can read an API key's secret hash, and the database itself
  computes whether a reconciliation matched.
- The ledger engine (`packages/ledger`): builders for every entry type, balance math and
  reconciliation, proven with thousands of random histories against a model of the chain. Entries
  are stored with accounts created on first use, without deadlocks under parallel load.
- `pnpm db:seed` for a clearly labelled demo organization, and a CI job that applies every
  migration to a fresh database and upgrades a seeded database from the previous version.

Full plan with task IDs and acceptance criteria: [implementation plan](docs/plan/implementation-plan.md).

## 8. Repository structure

```
.
├── apps/
│   ├── api/               ← public REST API (NestJS), port 4000
│   ├── indexer/           ← reads Stellar events, attributes deposits (NestJS), port 4100
│   ├── worker/            ← background jobs: webhooks, reconciliation (NestJS), port 4200
│   ├── web/               ← dashboard and public website (Next.js), port 3000
│   └── docs/              ← documentation (Next.js), port 3001, shown at `/docs` of the website
├── packages/
│   ├── core/              ← shared foundations: environment validation, later IDs and money
│   ├── observability/     ← logging, request IDs, metrics, tracing
│   ├── config/            ← shared TypeScript and Vitest settings
│   ├── db/                ← database schema, migrations, row-level security, queries
│   ├── ledger/            ← double-entry domain and reconciliation math (no I/O)
│   ├── stellar/           ← Stellar codec, routing strategies, event decoders, chain sources
│   ├── schemas/           ← API contracts (Zod) → openapi.json
│   ├── sdk/               ← TypeScript SDK (client, retries, paging, webhook verification)
│   └── ui/                ← design tokens, Tailwind theme, React components for the dashboard
├── examples/
│   └── merchant-node/     ← example shop (Express): addresses, balances, signed webhooks
├── contracts/
│   └── centrava-vault/    ← Soroban vault template (Rust), testnet only and unaudited
├── infra/                 ← Dockerfiles and the local Docker Compose stack
├── scripts/               ← repository scripts (e.g. env:init)
├── spikes/
│   └── p0-protocol-proof/ ← Phase 0 experiment: scripts, test contracts, recorded testnet data
├── docs/                  ← product, architecture, design, security, plan, decisions
├── .github/               ← CI workflows, issue and PR templates, CODEOWNERS
├── CONTRIBUTING.md · CODE_OF_CONDUCT.md · SECURITY.md
└── CLAUDE.md              ← rules for the AI coding agent working on this repo
```

Each app, package and example has its own README.

Folder-by-folder details: [repository structure](docs/engineering/repository-structure.md).

## 9. Getting started

### Prerequisites

| Tool | Version | Notes |
|---|---|---|
| Node.js | 26.15.0 | version in `.nvmrc` (`fnm install` / `nvm install`) |
| pnpm | 12.29.0 | `npm install -g pnpm@12.29.0` (Corepack cannot run pnpm 12) |
| Docker | Engine 25+ with Compose v2 | for PostgreSQL and the local Stellar network |
| Rust, a C compiler, Stellar CLI | [rustup](https://rustup.rs), `build-essential` or Xcode tools, [30.0.1](https://github.com/stellar/stellar-cli/releases) | to deploy a vault, so for your first deposit |
| gitleaks | 8.30+ | optional: secret scan before each commit (CI always runs it) |

### Run the platform locally

```bash
git clone https://github.com/soumen0818/CENTRAVA.git centrava && cd centrava
pnpm install          # dependencies + git hooks
pnpm env:init         # creates .env with random local secrets (never committed)
pnpm dev:infra        # PostgreSQL 18 + private Stellar network, waits until healthy
pnpm db:migrate       # creates the database schema (safe to re-run)
pnpm db:seed          # test assets and a demo organization (sample data); `pnpm db:assets` for the assets only
pnpm dev              # all five apps in watch mode
```

| What | Where |
|---|---|
| Website, and the dashboard behind it (start at `/sign-up`) | http://localhost:3000 |
| Documentation | http://localhost:3000/docs |
| API reference (Scalar) | http://localhost:4000/v1/reference |
| API health | http://localhost:4000/healthz |
| API metrics (internal) | http://localhost:9464/metrics |
| Stellar RPC (local network) | http://localhost:8000/rpc |

Port 5432 already used by another Postgres? See
[troubleshooting](docs/engineering/local-development.md#8-troubleshooting).

### Check your changes

```bash
pnpm build && pnpm check    # lint (Biome, module boundaries, unused code) + typecheck + tests
pnpm test:integration       # database and API auth tests against a throw-away PostgreSQL (needs Docker)
pnpm test:reliability      # the indexer while its RPC and database fail, plus a 100k backlog (needs Docker, long)
pnpm test:performance      # deposit and API speed on a large database (needs Docker, 3 minutes)
pnpm test:e2e              # browser tests, sign-up to credited deposit (needs pnpm dev:infra)
pnpm demo:record           # records the demo video of the MVP (needs pnpm dev:infra, ffmpeg, gitleaks)
```

Ports, environment variables, networks, Docker images and troubleshooting:
[local development](docs/engineering/local-development.md) and [infra/README.md](infra/README.md).

### Run the Phase 0 protocol proof (testnet)

Needs Rust (stable) with the `wasm32v1-none` target and `stellar-cli` ≥ 30.0.1 as well.

```bash
cd spikes/p0-protocol-proof
pnpm install
pnpm spike:all        # runs every step in order; safe to re-run (never sends twice)
```

What each step does and what to expect:
[`spikes/p0-protocol-proof/README.md`](spikes/p0-protocol-proof/README.md).

## 10. Documentation

All design and planning lives in [`docs/`](docs/).

| You are | Start here |
|---|---|
| **New to the project** | [Vision](docs/product/vision.md) → [Architecture overview](docs/architecture/overview.md) → [Glossary](docs/product/glossary.md) |
| **A developer** | [Repository structure](docs/engineering/repository-structure.md) → [Coding standards](docs/engineering/coding-standards.md) → [Testing strategy](docs/engineering/testing-strategy.md) → [Local development](docs/engineering/local-development.md) |
| **Integrating with Centrava** | [API guidelines](docs/api/api-guidelines.md) → [API reference (draft)](docs/api/api-reference-draft.md) → [Webhooks](docs/architecture/webhooks.md) → [SDK](packages/sdk/README.md) |
| **Reviewing security** | [Threat model](docs/security/threat-model.md) → [Security architecture](docs/security/security-architecture.md) → [Vault contract](docs/architecture/vault-contract.md) |
| **Following the plan** | [Implementation plan](docs/plan/implementation-plan.md) → [P0 report](docs/research/p0-report.md) → [Decisions (ADRs)](docs/decisions/index.md) |

<details>
<summary><strong>Full documentation map</strong></summary>

```
docs/
├── discussion/
│   └── spec-review.md                 ← how the original research was corrected, and why
├── product/
│   ├── vision.md                      ← why Centrava exists, who it is for, how it is different
│   ├── prd-mvp.md                     ← MVP requirements, user stories, acceptance criteria
│   ├── mvp-acceptance.md              ← every MVP promise with its evidence, and the demo
│   └── glossary.md                    ← every domain term, defined once
├── architecture/
│   ├── overview.md                    ← system context, processes, trust boundaries, data flow
│   ├── stellar-integration.md         ← CAP-84 / CAP-67, addresses, events, RPC, SDK 17 notes
│   ├── indexer-and-processing.md      ← ingest pipeline, cursors, idempotency, replay, backfill
│   ├── ledger-and-reconciliation.md   ← double-entry ledger, account model, reconciliation math
│   ├── data-model.md                  ← PostgreSQL schema (tables, keys, constraints, RLS)
│   ├── vault-contract.md              ← Soroban vault design and security
│   └── webhooks.md                    ← event catalogue, signing, retries, SSRF protection
├── api/
│   ├── api-guidelines.md              ← REST conventions: IDs, errors, pagination, idempotency
│   ├── api-reference-draft.md         ← resources and payloads (pre-OpenAPI draft)
│   └── sdk.md                         ← TypeScript SDK design
├── design/
│   ├── ux-and-information-architecture.md ← navigation, flows, page specs, UI states
│   ├── design-system.md               ← tokens (WCAG-checked), typography, components
│   └── brand.md                       ← name, voice, logo and its files, trademark checklist
├── security/
│   ├── threat-model.md                ← STRIDE threat model and mitigations
│   └── security-architecture.md       ← authentication, RBAC, API keys, secrets, audit
├── engineering/
│   ├── tech-stack.md                  ← every technology, pinned version, and why
│   ├── repository-structure.md        ← monorepo layout and module boundaries
│   ├── coding-standards.md            ← conventions for TypeScript, Rust, SQL, git, reviews
│   ├── testing-strategy.md            ← test pyramid, tools, required test suites
│   ├── local-development.md           ← developer environment setup
│   └── open-source-governance.md      ← license, contribution, security policy, releases
├── operations/
│   ├── environments-and-deployment.md ← testnet / mainnet, hosting, CI/CD, secrets
│   └── observability-and-runbooks.md  ← logs, metrics, alerts, incident runbooks
├── decisions/                         ← Architecture Decision Records; index.md = list + template
├── plan/
│   ├── implementation-plan.md         ← phases, task IDs, acceptance criteria
│   └── agent-playbook.md              ← how the AI agent executes tasks safely
├── learning/
│   └── concepts-explained.md          ← plain-language explanations of every concept used
└── research/
    ├── verification-log.md            ← what was verified, from which source, on which date
    └── p0-report.md                   ← Phase 0 testnet proof: results, surprises, GO/NO-GO
```

</details>

**Documentation conventions**
- **Decisions:** every significant decision is an ADR (`Proposed`, `Accepted`, `Superseded`,
  `Rejected`). Accepted ADRs are never edited; a new ADR supersedes them.
- **Evidence:** facts about Stellar and third-party tools carry a source and date in the
  [verification log](docs/research/verification-log.md).
- **Normative words:** *MUST*, *SHOULD* and *MAY* follow RFC 2119.
- **Diagrams:** Mermaid, rendered natively by GitHub.
- **Docs and code together:** a pull request that changes behaviour updates the docs too.

## 11. Security and safety principles

- **Non-custodial:** Centrava never holds keys that can move funds.
- **Integer money only:** amounts are `NUMERIC(39,0)`, `bigint` or decimal strings. Never
  floating point.
- **Exactly-once accounting:** database constraints make event processing idempotent. The ledger
  is append-only and balanced per asset.
- **Fake-token defence:** only allow-listed token contracts whose IDs Centrava derives itself can
  create deposits.
- **Tenant isolation:** every API query runs under PostgreSQL row-level security.
- **No secrets in the repository:** `.env.example` holds placeholders only.
- **Testnet first:** mainnet is disabled until the readiness gate (Phase 12) is passed.

**Found a vulnerability?** Please do not open a public issue. Report it privately as described in
[SECURITY.md](SECURITY.md).

## 12. Contributing and license

- **Contributions:** issues, ideas, documentation and code are welcome. How we work:
  [CONTRIBUTING.md](CONTRIBUTING.md). Everyone follows the [Code of Conduct](CODE_OF_CONDUCT.md).
- **License** ([ADR-0013](docs/decisions/0013-licensing.md)):

  | What | License |
  |---|---|
  | Apps (`apps/*`) and internal packages | [AGPL-3.0-only](LICENSE) |
  | `packages/core`, `packages/sdk`, `packages/stellar`, `contracts/` (code you embed in your own systems) | [Apache-2.0](packages/stellar/LICENSE) |
  | Documentation (`docs/`) | [CC BY 4.0](docs/LICENSE) |

  In short: build the SDK, the Stellar helpers and the vault contract into anything, including
  closed products. If you run a modified Centrava platform as a service, share your changes.
- **Commits** follow [Conventional Commits](https://www.conventionalcommits.org/) and carry a
  DCO sign-off (`git commit -s`).
