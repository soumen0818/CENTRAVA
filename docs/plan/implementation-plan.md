# Implementation Plan

> **Status:** Proposed · **Updated:** 2026-12-15 · **Team:** founder + Claude (implementing agent)
> **How to use:** work phase by phase. Each task has an ID (`P4-T03`), dependencies, deliverables
> and acceptance criteria (AC). A task is done only when its AC and the global Definition of Done
> ([coding-standards §8](../engineering/coding-standards.md#8-definition-of-done-every-task))
> are met. Execution rules for the agent: [`agent-playbook.md`](agent-playbook.md).
> **No dates.** Phases end when their **exit criteria** are met, not when time runs out (spec-review
> B12).

## Overview

```mermaid
flowchart LR
  P0[P0 Protocol proof<br/>GO / NO-GO] --> P1[P1 Foundation]
  P1 --> P2[P2 Core domain<br/>db + ledger]
  P1 --> P3[P3 Stellar layer<br/>codec, decoder, vault]
  P2 --> P4[P4 Indexer]
  P3 --> P4
  P2 --> P5[P5 API]
  P4 --> P6[P6 Webhooks]
  P5 --> P6
  P5 --> P7[P7 Dashboard]
  P4 --> P8[P8 Reconciliation<br/>+ exceptions]
  P5 --> P8
  P6 --> P9[P9 SDK, docs, sample app]
  P7 --> P10[P10 Hardening<br/>MVP release]
  P8 --> P10
  P9 --> P10
  P10 --> P11[P11 Beta]
  P11 --> P12[P12 Mainnet gate]
  D[Track D: customer discovery<br/>founder, continuous] -.informs.-> P11
```

| Phase | Outcome | Exit criteria (summary) |
|---|---|---|
| **P0** | Protocol assumptions proven on testnet | All "(verify in P0)" items answered; fixtures recorded; GO decision written |
| **P1** | Working monorepo, CI, local stack | `pnpm dev:infra && pnpm dev` runs; CI green; OSS files in place |
| **P2** | Database schema + ledger domain | migrations, RLS, immutability and balance constraints tested; ledger property tests pass |
| **P3** | Stellar package + vault contract | codec/decoder fixtures pass; vault tests pass; local-network integration test passes |
| **P4** | Indexer end to end | deposits credited from real local-network transfers; replay, restart and gap tests pass |
| **P5** | API with auth, RBAC, keys, core resources | OpenAPI generated; cross-tenant suite passes; idempotency works |
| **P6** | Signed, retried webhooks + event log | Standard Webhooks vectors pass; SSRF suite passes; retries keep event ID |
| **P7** | Dashboard for operations and developers | all MVP pages with all states; Playwright + axe pass in both themes |
| **P8** | Reconciliation + exception workflows | injected mismatch detected; exception lifecycle works in API and UI |
| **P9** | SDK, docs site, sample app, quick start | a fresh developer reaches a credited deposit in < 15 min using docs only |
| **P10** | Testnet MVP released | PRD §7 Definition of Done fully checked; demo recorded |
| **P11** | Beta for pilots | M/memo strategies, manual attribution, payouts recording, exports, scheduled reconciliation, backfill |
| **P12** | Mainnet readiness | gate checklist complete (security reviews, drills, legal) |

---

## Track D — Customer discovery (founder-led, runs in parallel from day one)

| ID | Task | AC |
|---|---|---|
| D-T01 | Write the interview guide from spec §3.5 questions; add W-vs-M-vs-memo questions ("Do your users deposit from exchanges? Which wallets?") | guide in `docs/research/discovery/interview-guide.md` |
| D-T02 | Run ~10 interviews (Stellar wallet devs, PSPs, exchanges, treasury teams) | anonymised notes in `docs/research/discovery/` (no personal data in the public repo; keep raw notes private) |
| D-T03 | Synthesise: pain severity, current solutions, blockers (custody, compliance, uptime), willingness to integrate an external or open-source service | synthesis doc; updates to vision §5 hypotheses |
| D-T04 | Secure 3 pilot interests, 1–2 integration commitments | list (private) + public anonymised summary |
| D-T05 | Run trademark and domain checks (brand.md §4) | checklist completed with dates |

Discovery results can re-order Beta (P11) priorities. They do not block P0–P10.

---

## P0 — Protocol proof and decisions (GO / NO-GO)

**Goal:** prove the spec's Day-3 checkpoint (spec §18) and answer every "(verify in P0)" item
before investing in the platform. Work in `spikes/p0-protocol-proof/` (throwaway quality, but
committed).

| ID | Task | Depends | AC |
|---|---|---|---|
| P0-T01 ✅ | Founder confirms decisions D1, D2 in spec-review Part C (D1, D2 confirmed 2026-12-16; D4 confirmed 2026-12-15; D3 deferred to before the repo goes public) | — | ADRs 0003, 0004 set to Accepted or replaced |
| P0-T02 ✅ | Initialise git repo, `.gitignore`, root README already present, `CLAUDE.md`; first commit of docs | — | repo on GitHub (private until the founder decides to open it) |
| P0-T03 ✅ | Spike setup: TS script project with pinned `@stellar/stellar-sdk@17.5.0`; stellar-cli ≥ 30.0.1 installed; testnet identities funded by friendbot | P0-T02 | `pnpm spike:setup` prints funded addresses |
| P0-T04 ✅ | Issue a test asset (`CTEST`) from a test issuer; deploy its SAC; derive SAC IDs for native XLM and `CTEST` with the SDK and compare with on-chain IDs | P0-T03 | derived ID == deployed ID for both |
| P0-T05 ✅ | Write and deploy a minimal vault (Rust, soroban-sdk 30.0.0) with `__constructor(admin)` + `withdraw`; check OpenZeppelin Stellar Contracts availability and compatibility | P0-T03 | contract `C…` on testnet; notes on the OZ library in verification log |
| P0-T06 ✅ | Encode W addresses for IDs 1001, 1002, random 63-bit, `2^63−1`; send SAC transfers of different amounts to each | P0-T04, T05 | 4 successful transactions |
| P0-T07 ✅ | Fetch with `getEvents` (filter: topics with vault address, no `contractIds`); decode `to`, `to_muxed_id`, amount; attribute to the correct ID; **record raw responses as fixtures** | P0-T06 | each transfer maps to the right ID; fixtures saved; answers: 4th-topic presence, omitted-`contractIds` behaviour, max topic arrays per filter, event ID format → `event_index` parsing |
| P0-T08 ✅ | Send classic payment with `MEMO_ID` to a G account and a payment to an `M…` address; record event shapes (for Beta) | P0-T03 | fixtures + confirmation of CAP-67 memo → `to_muxed_id` |
| P0-T09 ✅ | Issuer sends to W (expect `mint`); vault withdraws (expect outbound `transfer`); failed transaction attempt (confirm no transfer event) | P0-T06 | fixtures; failed-tx behaviour documented |
| P0-T10 ✅ | Fake-token attack: deploy a custom contract that emits `["transfer", X, VAULT]` with `to_muxed_id`; confirm our filter logic would reject it (not allow-listed) | P0-T07 | fixture + note |
| P0-T11 ✅ | Measure ledger close times (sample 1,000 ledgers); cite SDF's finality documentation; record `getHealth` retention on SDF testnet RPC | P0-T03 | numbers in verification log |
| P0-T12 ✅ | Check state-archival/TTL behaviour for the vault instance and SAC balances (auto-restore since CAP-66?) | P0-T05 | documented guidance for vault README |
| P0-T13 ✅ | Write the **P0 report**: answers, surprises, required doc updates, GO/NO-GO | all | `docs/research/p0-report.md`; affected docs updated in the same PR |

**Exit:** GO decision recorded. On NO-GO: stop, discuss, and revise architecture docs before P1.

> **Status 2026-12-16:** all tasks done. The founder created the GitHub repository
> (`soumen0818/CENTRAVA`, public by founder decision; the private research stays out of git). Report and recommendation **GO**:
> [`../research/p0-report.md`](../research/p0-report.md). The GO decision becomes final when the founder confirms.

---

## P1 — Repository foundation

| ID | Task | Depends | AC |
|---|---|---|---|
| P1-T01 ✅ | Monorepo scaffold: pnpm workspace, Turborepo, `packages/config` (tsconfig bases with strict flags, Biome config, Vitest preset), `.nvmrc` (Node 26), `packageManager` pin, TypeScript 6.0.x | P0 | `pnpm install && pnpm build` succeeds on empty packages |
| P1-T02 ✅ | Create all apps and packages as skeletons per repository-structure (each with `package.json`, `tsconfig`, `src/index.ts`, one passing test) | T01 | `pnpm test` runs one test per package |
| P1-T03 ✅ | NestJS app skeletons (api, indexer, worker) with health endpoints; Next.js 16 skeletons (web, docs) | T02 | all start with `pnpm dev`; `/healthz` returns 200 |
| P1-T04 ✅ | `packages/core/env`: Zod-validated env loader; `.env.example` with every variable (placeholders) | T02 | missing or placeholder secret → process exits with clear message (test) |
| P1-T05 ✅ | `packages/observability`: Pino logger factory with redaction, request-ID middleware, prom-client registry, optional OTel bootstrap | T03 | log redaction test passes; `/metrics` exposed on internal port |
| P1-T06 ✅ | Docker: multi-stage Dockerfiles per app (non-root, slim); `infra/compose/docker-compose.yml` with `postgres:18` + Stellar quickstart (pinned digest), health checks | T03 | `pnpm dev:infra` brings up healthy containers |
| P1-T07 ✅ | Quality gates: Biome, dependency-cruiser boundary rules, knip, lefthook (format, lint-staged, gitleaks), commitlint | T02 | violating import fails `pnpm lint`; commit with bad message rejected |
| P1-T08 ✅ | GitHub Actions `ci.yml` (lint, typecheck, unit, build), `codeql.yml`, `scorecard.yml`; actions pinned by SHA; Renovate config (group updates, no auto-merge for runtime deps, Stellar packages flagged) | T07 | CI green on PR |
| P1-T09 ✅ | OSS files: `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, issue and PR templates, `CODEOWNERS`, DCO check | P0-T01 | files present; CI checks DCO. LICENSE file(s) and the SPDX header check are added once D3 is decided, before the repo goes public |
| P1-T10 ✅ | Update root README "Getting started"; finalise `local-development.md` to match reality | all | a fresh clone follows the README to a running stack |

**Exit:** fresh clone → running stack in < 10 min; CI green; all OSS files present.

> **Status 2026-12-16: Phase 1 complete** (merged to `main` in PR #1). A fresh clone reached a
> running stack (infrastructure healthy + all five apps answering `/healthz`) in about one minute,
> and `pnpm build && pnpm check` passed there. CI is green on `main` (build, lint, typecheck,
> tests, five Docker images, gitleaks, CodeQL, Scorecard). CodeQL's first run flagged a
> check-then-write race in `scripts/init-env.ts`; fixed by creating `.env` atomically. GitHub
> dependency review is not available for this repository (dependency-graph API returns 404,
> likely because of SHA-256 git objects), so that job was removed. Deviations: NestJS 12.6.3, Next.js 16.5.1, Turborepo 2.11.14 and `@swc/core` 1.16.30
> are one patch behind because pnpm's 24-hour release-age rule refused the newest versions
> ([tech stack](../engineering/tech-stack.md)); the local Stellar node runs without Horizon (V25).
> Open items for the founder: the Code of Conduct contact address, enabling GitHub private
> vulnerability reporting, and installing the Renovate app.

---

## P2 — Core domain: core, db, ledger

| ID | Task | Depends | AC |
|---|---|---|---|
| P2-T01 ✅ | `packages/core`: TypeID helpers (prefix registry from data-model §5), UUIDv7, `RawAmount` + exact `formatAmount`/`parseAmount`, `DomainError` + error codes, `Result` type | P1 | property tests: format/parse round-trip for random i128 + decimals 0–18; wrong-prefix IDs rejected |
| P2-T02 ✅ | `packages/db`: Drizzle setup with `pg`; DB roles (`owner`, `app`, `system`, `readonly`) migration; `tenantTx(principal, fn)` helper setting transaction-local RLS context; `systemTx(fn)` | P1 | integration test: queries without context fail closed |
| P2-T03 ✅ | Schema + migrations: organizations extension fields, assets, destinations, destination_assets, customers, deposit_addresses (data-model §4.2–4.3) with RLS policies | T02 | cross-tenant RLS tests on each table; unique constraints tested |
| P2-T04 ✅ | Schema: indexer_streams, chain_events, replay_requests, deposits, outflows (§4.4–4.5) | T02 | unique event-key constraints tested; `network_epoch` present |
| P2-T05 ✅ | Schema: ledger_accounts, journal_entries, ledger_postings + `postings_balanced` deferred trigger + immutability triggers + grants (§4.6, ledger doc §4) | T02 | unbalanced entry rolls back at commit; UPDATE/DELETE on postings fails for all app roles |
| P2-T06 ✅ | Schema: exceptions, exception_events, reconciliation_runs/items, api_keys, webhook tables, outbox_events, idempotency_keys, audit_logs (+ immutability) (§4.7–4.10) | T02 | migration applies cleanly; audit immutability tested |
| P2-T07 ✅ | `packages/ledger`: account keys, entry builders (deposit_credit, deposit_suspense, outflow_detected, internal_transfer), `assertBalanced`, balance math, `reconcile()` pure function (R1–R3) | P2-T01 | fast-check: random event sequences → Σ postings = 0 per asset; R2 always holds; worked example from ledger doc reproduces exactly |
| P2-T08 ✅ | Ledger persistence in `packages/db`: `postJournalEntry(tx, draft)`, lazy account creation (unique scope), `balanceOf(account, asOfLedger?)` | T05, T07 | concurrent posting test (10 parallel tx) → correct balances, no deadlocks |
| P2-T09 ✅ | Seeds: demo org with clearly labelled sample data; test factories | T03–T06 | `pnpm db:seed` idempotent |
| P2-T10 ✅ | Migration CI job: apply all migrations to a fresh DB + previous release snapshot | T03–T06 | runs in CI |

**Exit:** all schema, RLS, constraint and ledger tests green.

---

## P3 — Stellar layer: codec, decoder, sources, vault

| ID | Task | Depends | AC |
|---|---|---|---|
| P3-T01 ✅ | `packages/stellar/network`: network config (passphrases, RPC URLs), startup check of `getNetwork` passphrase | P1 | mismatch → error (test with mock RPC) |
| P3-T02 ✅ | `strkey`: wrappers over SDK (`encodeMuxedContractAddress`, `StrKey.decodeMuxedContract`, `extractBaseAddress`, M equivalents); bigint-only API | P0 | golden fixtures for ids 0, 1, 1001, 2^53+1, 2^63−1, 2^64−1; invalid checksum/version/length rejected |
| P3-T03 ✅ | Routing strategies: `muxed_contract` (MVP) + interfaces for `muxed_account`, `memo_id`; random ID allocator (CSPRNG, range [1, 2^63−1]) | T02 | allocator distribution test; never returns 0 or > 2^63−1 |
| P3-T04 ✅ | SAC ID derivation helper and asset verification (derived ID == contract ID) | P0-T04 | fixtures for XLM + CTEST on testnet and local |
| P3-T05 ✅ | Event decoder v1 (`decodeEvent`): transfer/mint/burn/clawback; routing kinds u64/text/bytes/none; tolerant of 3 or 4 topics per P0 findings; returns ok/skip/error | P0-T07..T10 | 100 % of P0 fixtures decode to expected results (snapshot tests); malformed → error, no throw |
| P3-T06 ✅ | `ChainSource` interface + `RpcEventSource` (getEvents, pagination, filter batching ≤ 5 filters, retries with backoff, `health()`) + `FakeChainSource` for tests (programmable gaps, duplicates, delays) | T01 | unit tests with recorded responses; fake supports all reliability scenarios |
| P3-T07 ✅ | Vault contract (`contracts/centrava-vault`): interface per vault-contract §3, roles, allow-list, pause, withdraw (MuxedAddress `to`), events, upgrade, two-step admin | P0-T05 | contract test list (testing-strategy §2.1) all pass; clippy clean |
| P3-T08 ✅ | Vault reproducible build + deploy scripts (`pnpm stellar:deploy-vault`), README with key-custody guidance and "unaudited" notice | T07 | Wasm hash stable across two clean builds |
| P3-T09 ✅ | Local-network integration test: deploy vault → SAC transfer to W → `RpcEventSource` fetch → decode → expected routing ID | T05–T08 | runs in CI against quickstart container |
| P3-T10 ✅ | Publish-ready packaging for `@centrava/stellar` (Apache-2.0, tsup, README) (publish later). Done with tsdown instead of tsup (ADR-0018); Apache-2.0 since ADR-0013 was accepted (2026-12-23) | T02–T06 | `pnpm pack` produces a valid tarball |

**Exit:** codec, decoder and vault proven against local network and P0 testnet fixtures.
✅ Met 2026-12-22: P0 fixtures decode exactly (P3-T05), the chain integration test proves the
whole flow on a fresh local network in CI (P3-T09).

---

## P4 — Indexer

| ID | Task | Depends | AC |
|---|---|---|---|
| P4-T01 ✅ | Stream manager: load streams per network; advisory-lock lease with renewal; standby takeover | P2, P3 | two instances → exactly one ingests (test); kill active → standby takes over |
| P4-T02 ✅ | Stage 1 ingest: fetch → TX1 (insert chain_events `ON CONFLICT DO NOTHING` + optimistic cursor update) → NOTIFY | T01 | duplicate pages produce no duplicate rows; crash before/after commit tests |
| P4-T03 ✅ | Gap and reset detection: compare cursor with `oldestLedger`, detect backwards ledgers; halt stream + platform exception | T02 | FakeChainSource scenarios pass; never skips |
| P4-T04 ✅ | Destination watch set: build filters from active destinations per network; refresh on change (LISTEN/NOTIFY or polling); **catch up a destination added after the stream's cursor from its registration ledger** (found in P4-T02) | T02 | new destination watched within 10 s; no payment to a new destination missed |
| P4-T05 ✅ | Stage 2 processor: claim pending events in chain order; TX2 per event; decode → validate (allow-list, amount, destination status) → attribute → deposit/outflow insert → ledger entry → exceptions → outbox → mark processed | T02, P2-T08 | happy path, unmatched (no id / unknown id / disabled address), unsupported asset, outflow, internal transfer, all tested with real Postgres |
| P4-T06 ✅ | Poison-event handling: attempts counter, `failed` after N, exception, continue | T05 | one bad event does not block later events |
| P4-T07 ✅ | Replay service: mark range pending (audited `replay_requests`), divergence detection by decoder version → `replay_divergence` exception | T05 | replaying a range twice changes no balances; divergence test |
| P4-T08 ✅ | Metrics + `/readyz` per indexer-and-processing §8 | T02, T05 | metrics visible; readiness reflects lease + lag |
| P4-T09 ✅ | Property test: random duplicated, reordered and replayed event streams → exactly one deposit + one entry per unique event; balances correct | T05 | 1,000 runs pass in CI (seeded) |
| P4-T10 ✅ | Crash-injection suite: throw at each step boundary in TX1/TX2, restart, compare final state with clean run | T05 | identical final state for all injection points |
| P4-T11 ✅ | Local-network e2e: real W transfers → credited deposits within 10 s; outflow from vault → outflow + entry | T05, P3-T09 | runs in CI |

**Exit:** NFR-1 (no duplicates) and NFR-5 (recovery) proven by tests; local e2e green.

---

## P5 — API

| ID | Task | Depends | AC |
|---|---|---|---|
| P5-T01 ✅ | Nest bootstrap: helmet, Zod validation pipe (strict), RFC 9457 exception filter with error catalogue, request-ID, Pino HTTP logging, OpenAPI generation + Scalar at `/v1/reference` | P1, P2 | invalid input → 400 problem+json with `code`; OpenAPI JSON generated and committed; CI diff job. **Done:** route contracts in `packages/schemas` (`defineRoute`), `@Route(contract)` + a global validation interceptor (nestjs-zod does not support NestJS 12, V58), `zod-openapi` generates `packages/schemas/openapi.json` and `docs/api/errors.md` (`pnpm api:contract`; CI step "API contract files are up to date"); responses are serialized through their schema; route-table meta-test |
| P5-T02 ✅ | Better Auth integration under `/v1/auth`: email/password, verification, reset, sessions, organization plugin (custom roles), TOTP 2FA; email sender abstraction (console in dev, SMTP/provider in prod) | T01 | sign-up → verify → sign-in → create org flow (e2e); org creator is owner. **Done:** Better Auth 1.7.31 inside Nest with an endpoint allow-list; auth tables (migrations 0015–0016) behind a new role `centrava_auth` that reaches only them; five custom roles; scrypt, 12-character minimum, required verification; encrypted TOTP secret and backup codes with lockout; 7-day idle and 30-day absolute sessions (DB trigger); client address from the connection; tokens redacted from logs; SMTP or log email; API integration tests (`apps/api/test/integration`) prove the flow (V59) |
| P5-T03 ✅ | Principal resolution: session (+ `Centrava-Environment`) or API key → `{orgId, environment, permissions, actor}`; global `PermissionGuard` with deny-by-default + build-time meta-test for unannotated routes | T02 | unannotated route fails the meta-test. **Done:** every contract must declare `access` (a permission or a public reason; the type system has no default); `@Public(reason)` for routes without a contract; global `AccessGuard` (`apps/api/src/auth`) denies anything undeclared, and the route-table meta-test fails on it (proven with a fixture); permission matrix in `@centrava/schemas` (tested row by row against security-architecture §2.3); API key format with CRC32 checksum, verified through `centrava_auth` (migration 0017, O13 closed); session rules: active organization, live membership and role, `Centrava-Environment`, dashboard-origin rule for changes (CSRF), `require_2fa`, mainnet switches; `GET /v1/whoami`; OpenAPI security schemes and `x-centrava-permission` (V60) |
| P5-T04 ✅ | API keys: create (session only, fresh auth), list, revoke; HMAC-SHA256 + pepper versioning; checksum; `last_used_at` async | T03 | secret shown once; revoked key → 401 within 5 s; test key cannot access mainnet. **Done:** `POST /v1/api-keys`, `GET /v1/api-keys` (cursor pages), `POST /v1/api-keys/{id}/revoke`; sign-in within 10 minutes; a key holds only permissions the member holds; audit entries in the same transaction; pepper rotation with `API_KEY_PEPPER_V2`; `last_used_at` after the response path, at most once a minute; shared contract helpers `publicId`, `paginationQuery`, `listOf`; integration tests prove the three criteria (revocation applies on the very next request) |
| P5-T05 ✅ | Idempotency middleware (IETF semantics, 24 h, fingerprint, in-progress lock) | T01, P2-T06 | replay / reuse / concurrent tests. **Done:** `Idempotency-Key` on protected POST routes (contracts declare `required` or opt out with a reason; creating an API key refuses it because its response holds the secret); quoted (draft -09) or bare keys, 1–255 characters; SHA-256 fingerprint of method, path, query and canonical JSON body; replay with `Idempotent-Replayed: true`; reuse → `422 idempotency_key_reused` (draft -09; was 409), duplicate in flight → `409 idempotency_request_in_progress` via a transaction-level advisory lock; missing where required → `400 idempotency_key_missing`. The key row, the handler's changes (`sharedTenantTx`: nested `tenantTx` calls join as savepoints) and the stored response commit in one transaction, so failures and crashes leave nothing behind and keys never stick. Expired keys are reused in place (migration 0018). Integration tests: replay, reuse, concurrent, failure rollback, scope, 204 |
| P5-T06 ✅ | Rate limiting (token bucket per key and IP) with RateLimit headers | T03 | 429 with `Retry-After` in test. **Done:** in-process token buckets (integer arithmetic, bounded memory) in the access guard: `api_key` and `member` (100 at once, 25/s), `ip` for public routes and `auth_failure` per address (60, 10/s; an exhausted address is refused before credential lookup); health probes exempt via the contract; IETF draft -12 headers `RateLimit-Policy` / `RateLimit`, `429 rate_limited` + `Retry-After`, documented in OpenAPI; `TRUST_PROXY` for the real client address. Also: breached-password check (HIBP, founder-approved). Deferred: limits shared across replicas (when there is more than one); per-account sign-in limits rejected (victim lockout) |
| P5-T07 ✅ | Audit service + interceptor for annotated actions | T03 | every action in security-architecture §4 writes an audit row (test per action as added). **Done:** `AuditService` (the only writer), `@Audited` routes run in one shared transaction with their entry (a failed entry rolls the change back), Better Auth database hooks (after commit) for 2FA and session revocation, one entry per organization of the user; §4 is now a table with a status per action, kept identical to `audit-actions.ts` by a test. Recorded and tested: `api_key.created`, `api_key.revoked`, `auth.two_factor.enabled/disabled` (renamed from `auth.2fa.*`: action segments must start with a letter), `session.revoked`. The rest arrive with their features (status column) |
| P5-T08 ✅ | Resources: organization, assets, destinations (on-chain existence check via RPC, allow-list endpoints; **record `watch_from_ledger` = the RPC's latest ledger at registration**, so the indexer catches the destination up from there, P4-T04; when the payer side of an earlier transfer is already a destination, request an audited replay of the range, O15/V55) | T03, P3 | per api-reference-draft. **Done:** `GET /v1/organization`, `GET /v1/assets` (permission `org:read`, not a new `assets:read`: the catalogue is public and every key preset holds it), `POST/GET/PATCH /v1/destinations` and `PUT/DELETE /v1/destinations/{id}/assets/{asset}`. Registration checks the address's checksum, then asks the RPC for the latest ledger and the contract (`wasm` accepted; missing → `destination_not_found_on_chain`, token contract → `destination_unsupported`; each RPC proves its network passphrase once; fallbacks in order; 503 when none answers); one organization per address (`destination_already_registered`, never saying which); archiving is final (`destination_archived`); allow-list only verified assets of the same network and epoch. Audit entries for every change. O15: after the destination commits (`AppDatabase.afterCommit`, so also with an `Idempotency-Key`), `request_destination_catch_up_replay` (migration 0019, SECURITY DEFINER, tenant-checked, derives the topic in SQL) records a replay of `[watch_from_ledger, last stored event naming it]` with an `indexer.replay_requested` entry; V66 |
| P5-T09 ✅ | Resources: customers, deposit addresses (get-or-create, random routing ID, Idempotency-Key required) | T05, T08, P3-T03 | duplicate POST with same key returns same address; routing ID uniqueness under concurrency . **Done:** `POST/GET/PATCH /v1/customers` (`external_ref` unique per environment, `409 external_ref_taken`; metadata string values only, ≤ 50 keys, ≤ 8 KB), `POST/GET /v1/deposit-addresses` and `POST /v1/deposit-addresses/{id}/disable` (audited, final). Get-or-create: `201` new, `200` existing (new `response.existing` in route contracts; the idempotency layer stores and replays the actual status); random 63-bit routing ID from a CSPRNG, redrawn on a collision (`INSERT … ON CONFLICT DO NOTHING`, so the transaction survives); the active-address unique key makes concurrent requests for one customer return one address. Refusals: `customer_archived`, `destination_paused`, `destination_archived`, Beta strategies `routing_strategy_unsupported`. Tests: duplicate POST with the same key → same address and status; 5 concurrent requests → one 201 and four 200s with one ID; 10 concurrent customers → 10 distinct routing IDs; V67 |
| P5-T10 ✅ | Resources: deposits, outflows, balances, ledger entries (read), with filters, cursor pagination, `expand[]` | T03, P4 | pagination stable under concurrent inserts (test). **Done:** `GET /v1/deposits` (+`/{id}`), `/v1/outflows` (+`/{id}`), `/v1/balances`, `/v1/customers/{id}/balances`, `/v1/ledger/entries` (+`/{id}`). Filters as query parameters, half-open ranges `created[gte\|lt]` and `ledger[gte\|lt]`; keyset pages on the UUIDv7 ID. `expand[]=customer,journal_entry,evidence`: whole page loaded in one query per expansion, and each expansion needs the shown resource's read permission (`customers:read`, `ledger:read`). Balances summed from postings at request time, optional `as_of_ledger`, liabilities shown positive. Migration 0020 stores the outflow `kind` (transfer, burn, clawback; existing rows classified from their stored event); migration 0021 `movement_evidence()` (SECURITY DEFINER) gives a tenant the chain events behind its own movements only. Deposit and outflow webhook snapshots now equal the API objects (`environment`, `reconciliation_status`, `journal_entry` added; a test compares them). Tests: pages repeat or skip nothing while a writer adds deposits (db and HTTP); filters; expansions and their permissions; other tenants' IDs 404; backfill; V68 |
| P5-T11 ✅ | Resources: exceptions (read + status/notes), events (read), indexer status | T03 | per draft. **Done:** `GET /v1/exceptions` (+`/{id}`; filters `status` (repeatable), `type`, `severity`, `deposit`, `outflow`, `opened[gte\|lt]`; `expand[]=trail`), `PATCH /v1/exceptions/{id}` (status and/or note; a note is required to resolve or dismiss; resolved and dismissed are final, `409 exception_closed`, notes still allowed; row locked; trail row, `exception.status_changed` audit entry and, on closing, `exception.resolved` in one transaction); `GET /v1/events` (+`/{id}`; the webhook envelope; filters `type`, `created[gte\|lt]`); `GET /v1/indexer/status` (aggregate of the network's watched streams through the SECURITY DEFINER `indexer_status()`, migration 0022, plus the RPC's latest ledger cached 5 s: `ok`/`behind` (> 60 ledgers)/`halted` with reason/`paused`/`idle`/`unknown`). The processor's `exception.opened` now carries the full Exception object, equal to the API's (tested). Operator command `pnpm db:resume-stream` (audited `indexer.stream_resumed`; refuses `halted_reset`). Overlap with P8-T04: transitions with trail and both events are done here; P8-T04 keeps flood aggregation and platform-notice fan-out. V69 |
| P5-T12 ✅ | Members and invitations wired to Better Auth with our role rules (last owner protection, fresh auth for role change) | T02, T07 | rules tested. **Done:** our own audited endpoints instead of Better Auth's management endpoints (which stay off): `GET/PATCH/DELETE /v1/members` (+`/{id}`), `POST/GET /v1/invitations`, `POST /v1/invitations/{id}/cancel`, `PATCH /v1/organization` (name, `require_two_factor`). Rules: owners only for the owner role; at least one owner (`409 last_owner`, checked under a per-organization advisory lock and enforced by the `members_keep_an_owner` trigger, tested under concurrency); fresh sign-in (10 min) for invite, role change, removal and the 2FA rule; 2FA required only by someone who has it (`two_factor_setup_required`); one pending invitation per address (partial unique index), 50 open per organization, 7 days; invitation email (testnet-marked, header-safe). Invitees accept or decline through Better Auth (4 endpoints allow-listed) with a hook refusing invitations whose inviter can no longer grant the role; `member.joined` audited with the request's origin. Names and emails through the SECURITY DEFINER `organization_members()`; API role grants in migration 0024. Audit: `member.invited`, `member.invitation_canceled`, `member.joined`, `member.removed`, `member.role_changed`, `org.settings_changed`. V70 |
| P5-T13 ✅ | **Cross-tenant suite** generated from the route table (org A vs org B; testnet vs mainnet) | T08–T12 | all endpoints covered; passes. **Done:** `apps/api/test/integration/cross-tenant.test.ts`: two organizations with one object of every kind (real API and processor), every route in `ROUTES` in three passes (B's session, B's API key, A in mainnet against its testnet objects); path and query IDs generated from each parameter's schema; 404 for named foreign objects, no trace of A (IDs raw or public, names, emails, addresses, transaction hashes) in any answer, A's data unchanged afterwards; a route without a case fails. Proven to fail when row-level security is switched off on one table. Also confirms by test that B may reuse A's `external_ref`, invite A's members and learns nothing from the refusal of A's vault address |
| P5-T14 ✅ | Generate typed client from OpenAPI for web and SDK (`@hey-api/openapi-ts`) | T01 | client builds; regenerated in CI. **Done:** `packages/sdk/scripts/generate-client.ts` (hey-api 0.99.0, pinned) writes `packages/sdk/src/generated/` (types, one function per operation, bundled fetch client: zero runtime dependencies); `pnpm api:contract` regenerates it with the contract; CI step "Generated API client is up to date" (`generate --check`, also catches extra files). Exposed as `@centrava/sdk/api` with `apiKeyAuth(key)` (bearer only, never the key in a cookie). The vendored runtime (MIT, notice in `THIRD_PARTY_NOTICES.md`, shipped) is `@ts-nocheck` and skipped by Biome, knip and the cycle rule; our generated types and functions stay fully strict. The dashboard gets `createDashboardClient(environment)` (`/api` proxy, `Centrava-Environment`, cookie sent by the browser); dependency rules let web import sdk. V71 |
| P5-T15 ✅ | Audit log read endpoint `GET /v1/audit-logs` (PRD FR-AUD-1; found missing in the P5 exit review: listed as MVP in the API reference, owned by no task) | T07 | owners and admins read their entries; other roles and every API key refused; public IDs only. **Done:** filters `action` (repeatable), `actor` (`usr_…`/`key_…`), `created[gte\|lt]`, cursor pages; environment entries only in their environment, organization-wide ones in both (RLS); actors as `usr_`/`key_`, targets with the prefix of their type (`AUDIT_TARGET_TYPES` in `@centrava/schemas`, which also now holds `AUDIT_ACTIONS`; `AuditService` targets are typed with it; a target type without a public ID shows `id: null`, an unknown one no target). Metadata writers fixed to store public IDs (`deposit_address.disabled`: `customer`, `destination`; `destination.asset_*`: `asset`; `indexer.replay_requested`: `destination`), so the log never shows a database ID. Integration test `audit-logs.test.ts`; added to the cross-tenant suite |

**Exit:** OpenAPI complete for MVP endpoints; cross-tenant, idempotency and permission suites pass.
**Exit met (2026-12-24):** every endpoint marked MVP in the [API reference](../api/api-reference-draft.md) is in `openapi.json`, except those owned by later phases (webhook endpoints and deliveries: P6-T01/T05/T06; reconciliation runs: P8). `POST /v1/indexer/replays` (marked S, platform operators) stays the operator command `pnpm db:replay`. The cross-tenant (P5-T13), idempotency (P5-T05) and permission (P5-T03 meta-test, per-route tests) suites pass in CI.

---

## P6 — Webhooks and event log (worker)

| ID | Task | Depends | AC |
|---|---|---|---|
| P6-T01 ✅ | Webhook endpoint management: create (secret shown once, envelope-encrypted), update, delete, rotate with overlap, test (`ping`) | P5 | secret never retrievable after creation; rotation overlap sends 2 signatures. **Done:** `/v1/webhook-endpoints` (create, list, get, PATCH, DELETE = archive, `rotate-secret`, `test`), `webhooks:read`/`webhooks:write`. Secrets sealed with `createSecretBox` (`@centrava/core/webhooks`): a fresh AES-256-GCM data key per secret, wrapped with a KEK derived (HKDF-SHA256) from `WEBHOOK_SECRET_KEK`, both layers bound to organization, environment and endpoint; the API now needs the KEK too. `centrava_app` can write but never read the ciphertexts, and rotation copies current → previous inside `rotate_webhook_endpoint_secret()` (migration 0026, SECURITY DEFINER, tenant-scoped); overlap 0–24 h (default 24), a second rotation retires the oldest secret, archiving drops the previous one. URLs checked with the P6-T03 rules at creation and URL change (`422 webhook_url_not_allowed`, detail per rule); `ALLOW_HTTP_WEBHOOKS` (testnet only, refused in production) uses the new `DEVELOPMENT_WEBHOOK_TARGET_POLICY`; URLs stored normalised. At most 16 non-archived endpoints per environment (advisory lock, so concurrent creations cannot pass it). Test pings: `webhook.ping` events with `outbox_events.endpoint_id` (migration 0025, tenant-safe FK, check: set exactly for pings), kept out of the event log. Audited: `webhook_endpoint.created`/`.updated` (changes)/`.deleted`/`.secret_rotated`, never the secret. Tests: 39 integration tests (secret absent from responses, database plaintext and audit log; `centrava_app` SELECT on the ciphertext refused; the worker's key opens it; a copied ciphertext does not open; after rotation both secrets decrypt and a delivery signed with both carries two signatures, each verifying), secret-box unit tests (every flipped bit refused), the 7 routes in the cross-tenant suite. V74 |
| P6-T02 ✅ | Signing module (Standard Webhooks) | — | passes reference-library vectors. **Done:** `@centrava/core/webhooks` (own entry point: it uses `node:crypto`): `generateWebhookSecret` (`whsec_` + base64 of 32 random bytes), `parseWebhookSecret` (canonical base64, 24–64 bytes), `signWebhook`/`webhookHeaders` (`v1,<base64 HMAC-SHA256("{id}.{ts}.{body}")>`, the body signed byte for byte; 1–2 secrets, both sent during a rotation), `verifyWebhook` (case-insensitive headers, repeated headers refused, ±5 min, `v1` entries only, at most 10 looked at, constant-time comparison of every pair, typed failure reasons). Tests: the reference library's known-answer vectors (JSON and all-256-bytes bodies), and `standardwebhooks` 1.4.2 (dev only) verifying what we sign, signing what we verify and producing identical signatures for random secrets, ids and bodies (fast-check). V72 |
| P6-T03 ✅ | `safe-fetch`: DNS resolve + IP pinning + blocklist + no redirects + timeouts + size cap | — | SSRF bypass suite passes (decimal/octal IPs, IPv6-mapped, rebinding, redirects, metadata IP). **Done:** rules in `@centrava/core/webhooks` (`parseWebhookUrl`, `resolveWebhookTarget`, `checkWebhookTarget`, `isPublicAddress`), shared with the API for endpoint creation: https only, ports 443/8443, no credentials, no single-label or internal-only names, every DNS answer public unicast (IPv4 special-purpose ranges refused; IPv6 only `2000::/3` minus Teredo, 6to4, documentation), else refused. `apps/worker/src/webhooks/http/safe-fetch.ts`: checks on every attempt, connects to the checked address only (pinned socket lookup; TLS still verifies the hostname), fresh agent per request, never follows redirects, one 10 s deadline over DNS, connect, TLS, send and body, first 2 KB of the body kept and the rest not read, 16 KB header cap; results `response` / `refused` / `failed` (`timeout`, `connection`, `tls`). Suite: 21 bypass spellings against a live local server that must receive nothing, pinning (a name no real DNS knows still connects; removing the pin fails 8 tests), re-check per attempt, redirects, deadline with a slow drip, body cap. The `ALLOW_HTTP_WEBHOOKS` (testnet, local development) policy is wired with the dispatcher (P6-T05). V73 |
| P6-T04 ✅ | Fan-out job: outbox → deliveries for matching enabled endpoints | P4, T01 | each event → exactly one delivery per endpoint (unique constraint). **Done:** `webhook_fanout_queue` (migrations 0027/0028), filled by an `AFTER INSERT` trigger on `outbox_events` in the event's transaction (runs as the inserting role; notifies `webhook_fanout`). `fanOutPendingEvents` (`@centrava/db`): one statement claims a batch (`FOR UPDATE SKIP LOCKED`), inserts `pending` deliveries (`uuidv7()`, `ON CONFLICT (event_id, endpoint_id) DO NOTHING`) for enabled endpoints of the same tenant, subscribed to the type and created no later than the event (pings: their endpoint only), and deletes the queue rows. Worker: `WebhooksModule` with `FanOutLoop` (drain, then notification or 1 s poll; exponential backoff with full jitter on failure; no lease needed), metrics (events, deliveries, failures, backlog, oldest age) and alerts `WebhookFanOutStuck`/`WebhookFanOutFailures`. Tests: 16 database tests (both write paths queue, rollback queues nothing, the API role cannot read the queue, matching rules, environments and organizations apart, pings, an existing delivery not duplicated, 4 concurrent workers over 120 events with no duplicate or gap, a crashed claim leaves events queued), 5 loop unit tests, and the real worker module against PostgreSQL (deliveries appear on their own, metrics, a burst of 50). V75 |
| P6-T05 ✅ | Dispatcher: claim due deliveries (`SKIP LOCKED`), sign, send, record attempt, schedule retry with jitter, dead-letter + exception, 410 auto-disable, per-endpoint concurrency | T02–T04 | retry schedule test with fake clock; event ID constant across attempts. **Done:** lease column `webhook_deliveries.locked_until` (migrations 0029/0030; exception type `webhook_endpoint_disabled`, subject `webhook_endpoint`). `claimDueDeliveries` / `recordDeliveryAttempt` (`@centrava/db`): claims serialised by a transaction-scoped advisory lock instead of `SKIP LOCKED`, so the cap of 10 in flight per endpoint is exact across workers; 60 s lease; the attempt, the new status and schedule, the 410 auto-disable and the exception (`webhook_endpoint_disabled` or `webhook_dead_letter`, announced as `exception.opened`, details with the URL's host only) are recorded in one transaction, and a stale worker's result is ignored. Worker (`apps/worker/src/webhooks/dispatch/`): pure retry policy (5 s … 10 h, ±20 % jitter, 8 attempts), `Dispatcher` (event envelope body shared with `GET /v1/events`, `webhook-id` = event ID, signed per attempt with the current time and both secrets during an overlap, SSRF-safe send, `ALLOW_HTTP_WEBHOOKS` testnet policy, now refused in production in the worker too), `DispatchLoop` (20 slots, claims as slots free, woken by the fan-out, stop waits for attempts in flight), metrics. Tests: fake-clock walk of the full schedule to `dead` with the same `webhook-id` and body on all 8 attempts, rotation overlap, 410, 4xx, connection error, unreadable secret, archived endpoint, per-endpoint cap, lease expiry and stale record, and the real worker delivering a committed event. V76 |
| P6-T06 ✅ | Manual retry endpoints (single, bulk by range) with audit | T05, P5-T07 | tested. **Done:** delivery log `GET /v1/webhook-deliveries` (filters endpoint, event, status, created range; pings included) and `/{id}` with attempts; `POST /v1/webhook-deliveries/{id}/retry` (`failed`/`dead`/`succeeded` → `pending`, one attempt; `failed_retrying` brought forward with its schedule; `pending` unchanged and unaudited) and `POST /v1/webhook-endpoints/{id}/retry-deliveries` (`failed`/`dead` in a creation range, oldest first, 1,000 per call with `has_more`); enabled endpoints only. No migration: centrava_app already had UPDATE on status and next_attempt_at. The worker treats "pending with an attempt" as manual (`ClaimedDelivery.manual`): a retryable failure ends it `failed`, without a schedule or a new dead letter. Audited as `webhook_delivery.manual_retry` (per delivery, or once per bulk call that queued something). Endpoint read without a lock (the worker locks delivery then endpoint; the reverse order could deadlock). Tests: 13 API integration tests (filters, pages, attempts, each status, disabled/archived, the 1,000 cap, audit, 404 across organizations, 403 for viewers, the worker's claim sees the retry as manual), 2 worker tests (a dead delivery retried by hand fails once to `failed` then succeeds; a succeeded one is resent with the same `webhook-id` and body), policy unit tests, the 4 routes in the cross-tenant suite |
| P6-T07 ✅ | Housekeeping jobs (pg-boss): idempotency-key expiry, attempt excerpt pruning (90 days), auto-disable sweep | T05 | jobs run on schedule in test. **Done:** pg-boss 12.42.1 in the worker (ADR-0008) in the `pgboss` schema, created by migration 0031 with USAGE and CREATE for `centrava_system` only (pg-boss installs itself there with `createSchema: false`; nothing in `public`). Four UTC cron jobs (`apps/worker/src/housekeeping/`): idempotency keys hourly, ended secret overlaps every 10 minutes (ciphertext destroyed; UPDATE granted in 0031), auto-disable sweep hourly (5 days of failures since the last 2xx, still tried in the last day → `auto_disabled` + `webhook_endpoint_disabled` exception announced as `exception.opened`), excerpts daily (90 days). Clean-ups in `@centrava/db` (`housekeeping.ts`): idempotent, batched, time passed in. Singleton queues, 3 retries with backoff, metrics `centrava_housekeeping_runs_total{job,result}` and `_rows_total{job}`, alert `HousekeepingFailing` (RB-11). Tests: 7 database tests (boundaries, batches, repeats change nothing, auto-disable cases, the pgboss schema refused to centrava_app and `public` refused to centrava_system), 3 worker tests with pg-boss's `TestClock` (each job runs at its cron time, once per occurrence with two workers; the real idempotency clean-up uses the clock's time; the real worker schedules all four and shuts down cleanly). V77 |
| P6-T08 ✅ | End-to-end: local transfer → credited → webhook to a test HTTP server → signature verified with the reference library | P4-T11, T05 | runs in CI. **Done:** the P4-T11 local-network test (`apps/indexer/test/integration/local-network.test.ts`, CI job "Chain integration (local network)") now also starts the built worker (`apps/worker/dist/main.js`) next to the built indexer, with a webhook endpoint registered for a test HTTP server on 127.0.0.1 (secret sealed as the API stores it; `ALLOW_HTTP_WEBHOOKS` on testnet). Real W-address transfers, an unmatched payment and a vault withdrawal produce 7 events; each reaches the receiver once, `standardwebhooks` 1.4.2 (the reference library) verifies every signature and timestamp and refuses a tampered body, `webhook-id` = the event ID, all 7 deliveries `succeeded` on the first attempt, the worker's metrics count 7, and SIGTERM stops it cleanly with no error logs and no secret in them. Locally the slowest webhook arrived 48 ms after its event was recorded. `pnpm test:chain` now builds the worker too |

**Exit:** webhooks reliable, signed and SSRF-safe; e2e green.

**Exit met (2026-12-24):** signing passes the Standard Webhooks reference vectors and is checked against `standardwebhooks` (P6-T02); the SSRF bypass suite passes (P6-T03); the fake-clock test walks the whole retry schedule with one `webhook-id` and body throughout, and manual retries keep it too (P6-T05/T06); delivery is at least once with leases, dead letters and auto-disable raising exceptions (P6-T05/T07); and the local-network end-to-end test delivers every event, verified by the reference library, in CI (P6-T08).

---

## P7 — Dashboard (web)

| ID | Task | Depends | AC |
|---|---|---|---|
| P7-T01 ✅ | `packages/ui`: tokens (design-system §3) as CSS variables + Tailwind v4 theme; theme switcher (no flash); fonts via `next/font` | P1 | contrast tests (automated) for token pairs. **Done:** `packages/ui/src/tokens.ts` holds the colour tokens for both themes and `theme.css` the matching CSS variables (switched by `data-theme`) plus the Tailwind 4.3.5 `@theme` with semantic utilities only (default palette removed); tests keep the two identical and check 84 colour pairs (42 per theme) against WCAG AA (all text on all four surfaces ≥ 4.5:1, controls and focus ring ≥ 3:1, status text on tints and button labels ≥ 4.5:1). `ThemeScript` (inline, CSP-nonce ready) applies the stored choice before first paint; `ThemeSwitcher` offers Light / Dark / System. Inter and Geist Mono are self-hosted with `next/font/local` from npm packages. Checked in headless Chromium: with every Next.js script blocked, a stored Dark choice still renders dark (no flash) |
| P7-T02 ✅ | shadcn/ui primitives copied and restyled; domain components: StatusBadge, AmountDisplay, AddressDisplay, HashDisplay, AssetBadge, SecretReveal, CodeSnippet, ConfirmActionDialog, EmptyState, ErrorState, StaleDataNotice, PermissionGate | T01 | component tests + Storybook-like gallery page (`/dev/ui`, dev only) with both themes. **Done:** shadcn-style primitives on `radix-ui` 1.9.1 in `packages/ui/src/primitives/` and the 12 domain components in `packages/ui/src/domain/`, exported from `@centrava/ui/react`; the status vocabulary (`src/status.ts`) uses the API's values, and a test in `apps/web` keeps it identical to the enums in `@centrava/schemas`. Component tests run in jsdom with Testing Library (keyboard, clipboard, focus, tooltips): the secret disappears for good after confirmation and never appears in an attribute, type-to-confirm must match exactly, a failed action keeps the dialog open with the error, gated actions stay focusable but inert, amounts never use floats (full i128 range). `/dev/ui` shows every component side by side in light and dark; production builds answer 404 and do not bundle it. Checked in headless Chromium: no console warnings, dialog focus starts on Cancel and Esc cancels, the permission reason appears on keyboard focus |
| P7-T03 ✅ | App shell: sidebar groups, org and environment switchers, testnet banner, command menu (⌘K with ID/hash/address jump), indexer health footer, same-origin API proxy, auth guard | T02, P5 | environment in URL; switching works; banner always visible on testnet. **Done:** `apps/web/components/shell/`, guard in `app/(app)/[org]/[env]/layout.tsx` + `proxy.ts`, API proxy in `lib/api-proxy.ts`, a minimal sign-in page with 2FA (sign-up and onboarding: T04). The API gained `Centrava-Organization` (the organization in the URL decides, not the session's shared active one), an exact `address` filter on `GET /v1/deposit-addresses` (migration 0032) and a slug rule for new organizations. Pages not built yet show a placeholder. Verified in a real browser against the real API (V80) |
| P7-T04 ✅ | Auth pages + onboarding flow (organization → destination → first customer → first deposit, live status) | T03, P5-T02 | Playwright flow from sign-up to credited deposit on local network. **Done:** sign-up, email verification, password reset and invitation pages; `/onboarding/organization`, then a setup guide at `/[org]/testnet/onboarding` whose progress is read from the API; a setup card on Overview. `pnpm test:e2e` starts the real stack and runs the exact payment command the page shows (CI: the chain job). The payment is a button since P9-T04 (V81) |
| P7-T05 ✅ | Operations: Overview, Deposits (table + filters in URL), Deposit detail (timeline, attribution, evidence, ledger entry, deliveries), Customers + detail, Balances, Outflows | T03, P5-T10 | all states implemented; Playwright tests per page. **Done:** `apps/web/components/operations/`; every list keeps its filters and page in the URL. The API gained `GET /v1/deposit-totals` (exact totals per asset and status, migration 0033) and `deposit` / `outflow` filters on `GET /v1/webhook-deliveries`. What each page leaves for later is listed in the [page specifications](../design/ux-and-information-architecture.md#4-page-specifications). 12 browser tests against real payments, one of them at phone width (V82) |
| P7-T06 ✅ | Developers: Quick start (live ticks), Destinations (+ deploy instructions), API keys, Webhooks (endpoints, delivery log, test send, retry), Event log | T03, P6 | SecretReveal once-only test; webhook test send visible in log. **Done:** `apps/web/components/developers/`. The quick start uses cURL until the SDK is published (P9), and its ticks are read from the API. Actions that need a recent sign-in ask for the password (and second factor) in place. The browser tests now also run the worker: 10 tests run the commands the page shows, receive, check, refuse and retry real signed webhooks, and sign in again when a session is old (V83). New setting for the dashboard: `API_PUBLIC_URL` |
| P7-T07 ✅ | Settings: Organization, Members (invite, roles), Security (2FA, sessions, require 2FA), Audit log | T03, P5-T12 | role-based visibility tests. **Done:** `apps/web/components/settings/`. Every role is tested on every settings page, and nine browser tests run the whole story: invite, join, change role, turn on and require two-factor, end sessions, remove (V84). Also a password change, and a set-up page for members who are kept out until they have two-factor. No API change. Not included: audit export (Beta), storing the theme per user |
| P7-T08 ✅ | Accessibility and responsiveness pass: axe in Playwright (both themes), keyboard-only critical flows, 1024 px layout | T04–T07 | zero serious/critical axe violations. **Done:** the browser tests scan every built page, its main dialogs and the shell menus with axe (WCAG 2.0–2.2 A and AA) in both themes, and fail on **any** violation, not only serious ones. No page scrolls sideways at 320, 1024 or 1280 px, and tables fit from 1024 px. Four flows run on the keyboard alone, checking the focus ring at every Tab stop: sign in and jump with ⌘K, create a customer, create and revoke an API key, change theme and filter. Fixed on the way: focus lost after closing a dialog, open menus hiding the page from screen readers while it stayed focusable, links marked by colour alone, sign-in and onboarding ignoring a change of system theme, tables too wide, and more (V85). Single-key shortcuts were dropped ([why](../design/ux-and-information-architecture.md#7-keyboard-shortcuts)). Not done: a test by a person who uses a screen reader |

**Exit:** every MVP page with loading, empty, error, stale and permission states; e2e + axe green.

**Exit met (2026-12-25)** for every page this phase builds. Reconciliation and Exceptions followed with
their data in P8 (P8-T05), under the same checks.

---

## P8 — Reconciliation and exception workflows

| ID | Task | Depends | AC |
|---|---|---|---|
| P8-T01 ✅ | On-chain balance reader (SAC `balance()` via simulation, returns ledger) | P3 | local-network test. **Done:** `createRpcBalanceReader(config)` in `packages/stellar` returns the exact balance with the ledger it is true for, using the same checks, retries and fallback RPCs as the event source. A failed read is always an error, never a balance of 0. On the local network, balances read continuously while eight payments arrived each matched the payments up to the ledger named (V86). `FakeBalanceReader` gives P8-T02 the same reader on the in-memory chain, where an event hidden from the indexer still changes the balance |
| P8-T02 ✅ | Reconciliation job (worker): snapshot algorithm (ledger doc §6.2), items, exceptions on discrepancy, set-based reconciled marking | P2-T07, P4, T01 | **injected mismatch** (manually inserted fake posting in a test DB, or an un-indexed outflow) detected with the correct diff. **Done:** the worker claims runs from the database (lease and fence), reads each balance with its ledger, waits for the indexer, then compares, records, opens exceptions, marks movements and emits `reconciliation.completed` in one transaction. A run that could not compare ends as `incomplete` or `failed` with a reason. Both injected mismatches are found with the exact difference: a fake posting (integration tests, and end to end on the local network with the built worker) and an outflow the RPC left out (worker integration test). Runs are started from the API in T03. Open: opening balances of vaults that were not empty (ledger doc §6.4) |
| P8-T03 ✅ | API: create, list and get runs | T02, P5 | per draft. **Done:** `POST /v1/reconciliation-runs` (optional `destinations` and `assets`; at most 5 in progress; audited), `GET` list (filters `status`, `started[gte\|lt]`; with a summary) and `GET /{id}` with items and asset checks. The API and `reconciliation.completed` build the run with one function. The API role can store a request, never a result. In the cross-tenant suite |
| P8-T04 ✅ | Exception lifecycle: dedupe keys, aggregation for floods, status transitions with trail, `exception.opened/resolved` events (transitions, trail and both events delivered early in P5-T11; remaining: flood aggregation, platform notices to affected organizations) | P4, P5-T11 | dust-flood test creates one aggregated exception. **Done:** 20 separate exceptions per destination and type (`unmatched_deposit`, `unsupported_asset`), then one collective exception that counts the rest until it is closed, with every deposit linked (`exception_deposits`, migration 0037) and `GET /v1/deposits?exception=`; tested with a flood, concurrent workers and a replay. Notices: organizations on a halted stream (`indexer_gap`, `indexer_reset`) and owners of a payment that could not be posted (`posting_failed`) get their own exception and webhook, without internal details; a resume adds a note. Open: closing platform exceptions by command |
| P8-T05 ✅ | UI: Reconciliation page + run detail; Exceptions queue + detail with actions by role | T03, T04, P7 | Playwright tests. **Done:** `reconciliation.tsx` and `exceptions.tsx` in `apps/web/components/operations/`, plus the last result and a "Run reconciliation" button on Overview and Balances. The browser tests run it on the local network: a match, then a vault that held 7 XLM before it was added (found as a difference of exactly 7), worked on as an exception until it is resolved. Every role is tested on every action; the accessibility and width checks cover the new pages. What is left for later is in the [page specifications](../design/ux-and-information-architecture.md#4-page-specifications). Fixed on the way: Overview offered the setup guide again after a second vault was added |

**Exit:** PRD FR-REC-1..4 and FR-EXC-1 met.

**Exit met (2026-12-25).** FR-REC-1 and 2: P8-T01, T02 (exact balances at a known ledger, and the check that
the ledger adds up). FR-REC-3: P8-T03, T05. FR-REC-4: injected mismatches in P8-T02, and in the browser in
T05. FR-EXC-1: P5-T11, P8-T04, T05.

---

## P9 — SDK, documentation site, sample app

| ID | Task | Depends | AC |
|---|---|---|---|
| P9-T01 ✅ | `@centrava/sdk`: client, resources, auto-pagination, retries with same idempotency key, typed errors, money helpers, webhook verification | P5-T14, P6-T02 | unit tests + contract tests against a running API; webhook verifier passes reference vectors. **Done:** version 0.1.0 with 13 resources covering every operation an API key may use (a test compares them with `openapi.json`), no dependencies, ES modules built with `tsc` (ADR-0019). Contract tests run it against the real API, with lost answers and amounts above 2^53; the worker's real deliveries are verified with it; `pnpm sdk:pack` installs the package as a customer would. Not published: that is a founder step |
| P9-T02 ✅ | Docs site (Fumadocs): Introduction, Concepts (deposit lifecycle, routing strategies, ledger, reconciliation, environments), Quick start, Guides (webhooks, verifying signatures, deploying a vault, handling unmatched deposits), API reference (OpenAPI), Error catalogue, Changelog, Self-hosting (draft) | P5, P6 | docs build in CI; broken-link check. **Done:** `apps/docs` with 14 written pages, the generated error catalogue and one page for each operation an API key may use. `pnpm docs:links` (CI) checks every link and section in the built site, and links into the repository. A browser test follows the quick start with the commands read from the page. No "try it" form, so nobody types an API key into the docs. Not deployed: hosting is decided in P10 |
| P9-T03 ✅ | `examples/merchant-node`: Express app that creates customers and addresses, receives webhooks, verifies, dedupes and shows balances | T01 | runs against local stack; documented. **Done:** `pnpm example:merchant`, a small Express app with its own SQLite database that imports only the SDK (dependency-cruiser enforces it). An event is saved together with its work, so repeats and crashes are harmless; balances come from the ledger. Unit tests sign with an independent library; a browser test sets it up in the dashboard, pays with the README's own commands and sends a webhook twice |
| P9-T04 ✅ | Testnet helper in dashboard ("Send test deposit") | P7 | sends a real testnet transfer to a chosen address. **Done:** `POST /v1/deposit-addresses/{id}/test-deposit`, SDK `depositAddresses.sendTest`, and the button in the setup guide, the quick start and on each address of a customer. A throwaway account funded by friendbot pays (ADR-0021); sent on the public testnet and the local network (V91) |
| P9-T05 ✅ | Fresh-developer test: someone (or the agent with a clean environment) follows only public docs to a credited deposit; time it; fix friction | T01–T04 | < 15 minutes, friction log resolved. **Done:** 8 min 54 s of computer time in an empty Ubuntu 24.04, tools included; ten problems found and fixed, then the whole path repeated ([report](../research/fresh-developer-test.md), V92). Done by an agent: a test with a person new to Centrava is still worth doing before the release |
| P9-T06 ✅ | Redesign, asked for by the founder before going on: colours ("Petrol"), Geist, a logo, and better UX in the dashboard and the documentation site | P7, P8, T02 | every page checked in a browser in both themes and on a phone; WCAG AA tests pass; brand and design documents updated. **Done:** new tokens and logo in `packages/ui`; overview with a chart (`interval` on `GET /v1/deposit-totals`), comparison and work list; compact filters; sign-in with a brand panel; way back from every record |
| P9-T07 ✅ | Public website in the same design: what Centrava does, for whom, and an honest status (testnet, not audited) | T06 | loads fast, works on phones, WCAG AA, no claims we cannot prove. **Done:** landing page, Product, Developers, Security and About with one header and footer; the dashboard's front door moved to `/dashboard` (ADR-0020); the theme choice counts only in the dashboard; sign-in pages with the logo at the form and a brand panel that explains the product. **Open, needs the founder:** contact address, privacy policy and terms before a public deployment |

**Exit met (2026-12-25).** The published quick start leads from an empty computer to a credited deposit in 8 min 54 s
of computer time (P9-T05). An agent did the test; reading time comes on top.

---

## P10 — Hardening and Testnet MVP release

| ID | Task | AC |
|---|---|---|
| P10-T01 ✅ | Full reliability suite (testing-strategy §2.5) in nightly CI | all scenarios pass. **Done:** `pnpm test:reliability` runs the whole indexer against an RPC and a database that fail in every listed way and then compares the books with an independent record, to the last unit; `nightly.yml` runs it with a 100k-event backlog, 5,000 random histories, the crash suite and the webhook and reconciliation failures. It found and fixed four defects: a lost connection could end a process, leak pool connections, or be counted against a payment, and a full RPC outage raised no alert |
| P10-T02 ✅ | Performance check: 100k-event backlog, p95 ingest lag, API p95 latencies; add indexes as measured | targets in PRD NFR-3 met. **Done:** `pnpm test:performance`, every night, on a business with 50,000 customers and 100,000 deposits (testing-strategy §2.6): ledger close to credited deposit p95 2.1 s with a simulated RPC (about 3.5 s expected on the testnet), API p95 55 ms. It found that the processor slowed down with the number of customers (15 events per second, now 153) and that some reads scanned whole tables (migration 0039) |
| P10-T03 ✅ | Internal security review against threat-model + ASVS L2 checklist; fix findings; update threat model | no open high/critical findings. **Done:** all 253 requirements of ASVS 5.0 level 2 and every threat ([review](../security/asvs-l2-review.md)); 11 findings fixed, three of them high: no security headers on the web, vulnerable packages, and no scan that would have found them. 14 requirements need a host and are conditions of P10-T04 to T08; 7 are accepted for the testnet |
| P10-T04 | ⚑ Hosting decision (D5); staging + production (testnet only) deployment with OIDC CI/CD, secrets manager, backups, alerts, status checks | deploy pipeline runs; restore drill performed once; the host items of the [security review](../security/asvs-l2-review.md#4-what-is-open) are met |
| P10-T05 | Observability: dashboards for indexer, processor, webhooks, API; alerts wired to runbooks | alert test fired and received |
| P10-T06 | Self-hosting compose file + guide (draft quality) | a clean VM runs the stack from the guide |
| P10-T07 | Walk PRD §7 Definition of Done item by item; record a demo video | every box checked with evidence links |
| P10-T08 | Release `v0.1.0`: changelog, signed images, SBOM; decide public visibility of repo | release published |

---

## P11 — Beta (pilot-ready)

Prioritise using Track D findings. Default order:

1. **M-address and memo-ID strategies** (G-account destinations; ownership verification by signed challenge; fee-event posting for XLM; MEMO_TEXT numeric coercion as an opt-in setting).
2. **Manual attribution** (suspense → customer) with reason, threshold approval and `deposit.attributed`.
3. **Outflow classification + payout recording API** (`/v1/payouts`): record business-executed withdrawals and match them to outflows.
4. **Scheduled reconciliation + email/Slack alerts**.
5. **CSV exports** (deposits, ledger, reconciliation).
6. **Backfill**: `LedgerMetaSource` (archive RPC `getLedgers` or Galexie data lake) + tooling.
7. **Second RPC provider** with failover; mainnet RPC provider evaluation.
8. Passkeys, IP allow-lists for API keys, `centrava listen` CLI.

Each item gets its own task breakdown (same format) when the Beta starts.

## P12 — Mainnet readiness gate (spec §16.4)

All required before `FEATURE_MAINNET=true` for any organization:

- [ ] Threat model refreshed; external penetration test of api/web; findings fixed
- [ ] Independent review of the vault template; README updated with the result
- [ ] Mainnet RPC: two providers, cross-checked balance reads for reconciliation
- [ ] Incident response runbook drill; backup/restore drill (RTO measured)
- [ ] Monitoring and on-call coverage defined
- [ ] Legal/compliance review for target jurisdictions (non-custodial model confirmed by counsel)
- [ ] Terms of service, privacy policy, DPA templates
- [ ] Pilot agreements explicitly stating no custody, no SLA, no audit claims
- [ ] Pricing (only after discovery, spec §21.13)
