# Testing Strategy

> **Status:** Proposed · Covers spec §17 in full, plus additions.
> **Philosophy:** the money path (decoder → attribution → ledger → reconciliation) is tested more
> heavily than anything else. Correctness is proven by tests, not assumed.

## 1. Test pyramid

| Level | Tooling | Scope | Runs |
|---|---|---|---|
| **Unit** | Vitest | pure functions: ledger, decoders, codec, money, permission checks, SSRF IP classification | every commit (seconds) |
| **Property-based** | fast-check | ledger invariants, idempotency under random event sequences, amount formatting round-trips | every commit |
| **Integration (DB)** | Vitest + Testcontainers Postgres | repositories, migrations, RLS, constraints, TX1/TX2 processing, outbox | every PR |
| **Integration (chain)** | Stellar quickstart local network + real SAC transfers | codec ↔ chain agreement, indexer end-to-end | every PR (`contracts` / `stellar` / `indexer` paths) |
| **API e2e** | Vitest + supertest against a booted Nest app + Postgres | endpoints, auth, permissions, errors, idempotency, cross-tenant suite | every PR |
| **API contract** | Vitest + `@seriousme/openapi-schema-validator` | `openapi.json` is valid OpenAPI 3.1 and matches the code; request objects are strict; every handler has a contract and every contract is mounted (route-table meta-test) | every commit; CI step "API contract files are up to date" |
| **Contract (Rust)** | `cargo test`, proptest; cargo-fuzz planned | vault | every PR touching `contracts/` |
| **Browser e2e** | Playwright + axe | critical user flows, accessibility, both themes | every PR (all of it) |
| **Testnet smoke** | scripted | deploy vault → transfer → webhook | planned with P10-T04; before release |
| **Reliability** | fault-injection harness (`pnpm test:reliability`) | spec §17.5 scenarios (§2.5) | nightly |
| **Self-hosting** | `scripts/check-selfhost.sh` | install by the guide, use, back up, restore, restart, on clean amd64 and arm64 machines; stop the indexer and receive the alarm | nightly |
| **Monitoring** | `pnpm monitoring:check` | every alert fires when it should and stays quiet when all is well (promtool); its metrics, runbook and documentation exist | every push |
| **Performance** | `pnpm test:performance` | deposit and API latency on a large database (§2.6) | nightly |

Coverage targets: `packages/ledger`, `packages/stellar` ≥ 95 % lines and branches; apps ≥ 80 %.
Coverage is a signal, not the goal.

## 2. Required test suites (traceable to spec §17)

### 2.1 Contract (spec §17.1)
init · admin auth · operator auth · unauthorized withdrawal rejected · unsupported token rejected
· zero/negative amount rejected · pause blocks withdraw · unpause admin-only · balance query ·
correct transfer to C, G, M and W recipients · events emitted · upgrade auth · two-step admin
transfer · MuxedAddress never stored.

Implemented in `contracts/centrava-vault/src/test.rs` (30 tests, every item above, plus check
order, TTL extension, idempotent pause, recipient-is-vault) and `test_properties.rs` (proptest,
200 cases: a random withdrawal succeeds exactly when every rule holds, and refused ones move
nothing). The upgrade test installs a separately built `VERSION = 2` Wasm and checks that state is
kept. Run with `pnpm contracts:test`; CI job "Contracts (Rust)" also runs rustfmt and clippy
(pedantic, warnings are errors).

### 2.2 Stellar (spec §17.2)
- Golden fixtures: encode/decode W and M for ids `0, 1, 1001, 2^53+1, 2^63−1, 2^64−1`.
- Invalid strkeys (bad checksum, wrong version byte, wrong length) are rejected.
- Distinct IDs map to distinct addresses; round-trip equality.
- Decoder fixtures (recorded in P0): W transfer, M transfer, memo-id, memo-text, memo-hash, mint
  to W, burn, clawback, non-muxed transfer, malformed topics, unknown event.
- **Fake-token test:** a custom contract emitting a look-alike transfer to a watched vault
  produces no credit and raises `unsupported_asset`.
- Wrong network passphrase → process refuses to start.
- Unknown routing ID → unmatched + suspense posting + exception.
- Replay the same range → no duplicates (DB counts unchanged).
- Restart mid-stream → identical final state.
- **Chain integration (P3-T09, done):** `packages/stellar/test/integration/local-network.test.ts`
  against a real quickstart network. Deploys the vault with the `stellar:deploy-vault` logic and a
  real stellar-cli (throwaway config directory), pays SAC transfers to W addresses for a random
  routing ID, 1001 and 2^63−1 plus a plain payment, withdraws to an M address as the operator,
  then fetches with `RpcEventSource` and decodes: every routing ID, amount, sender, emitting SAC
  and the vault's on-chain balance must match. A classic three-operation payment with MEMO_ID to a
  G destination checks memo routing and the TOID operation bits. `pnpm test:chain` (needs
  `pnpm dev:infra`); CI job "Chain integration (local network)" starts the digest-pinned
  quickstart image from `infra/compose`.
- **Indexer end to end (P4-T11, done):** `apps/indexer/test/integration/local-network.test.ts`, in
  the same `pnpm test:chain` run and CI job. Deploys a vault with the real `stellar:deploy-vault`
  CLI, registers it (watched from the current ledger) with two customers in a throwaway Postgres
  (`@centrava/db/testing`), and starts the built indexer (`node dist/main.js`) as its own process,
  as deployed. Then, on the real network: each customer's W-address payment must be a credited
  deposit within 10 s of the transaction succeeding (measured 0.2–1.0 s locally); an unknown W
  address and the plain C address become unmatched deposits in suspense with exceptions; the
  operator's withdrawal must be an outflow with an `outflow_detected` entry within 10 s (1.4 s);
  vault holdings equal the vault's on-chain SAC balance; the outbox has exactly one event per
  change; metrics and `/readyz` agree; SIGTERM shuts down cleanly and leaves no advisory lock.

### 2.3 Backend (spec §17.3)
- **Cross-tenant suite** (`apps/api/test/integration/cross-tenant.test.ts`, P5-T13): orgs A and B
  each get one object of every kind through the real API and processor. Every route in `ROUTES`
  then runs in three passes: B's owner session, B's API key (all grantable permissions), and A's
  own owner in mainnet against A's testnet objects. Path parameters and every query parameter that
  accepts an ID are filled with A's IDs (matched by the parameter's schema); bodies come from one
  small builder per route. A route naming A's object answers `404 resource_not_found`; no answer
  contains any of A's public or raw IDs, names, emails, addresses or transaction hashes (except
  what the caller itself sent); and A's own view of its data is identical before and after. A
  route without a case fails the suite. Checked by sabotage: with row-level security switched off
  on one table, the suite fails on the first leak.
- API key: scopes enforced, revoked key rejected within 5 s, test key cannot touch mainnet.
- Validation: unknown fields rejected, money as JSON number rejected, limits enforced.
- Pagination: stable under concurrent inserts.
- Idempotency: same key + same body replays; different body → 409; concurrent → 409.
- Ledger atomicity: injected failure after deposit insert rolls back everything.
- Webhook signing matches Standard Webhooks reference vectors; retries reuse event ID.
- Authorization guard: unannotated route fails the build (meta-test).
- Audit events created for every action listed in security-architecture §4.
- **Indexer pipeline property (P4-T09)**, `packages/db/test/integration/processor-property.test.ts`:
  1,000 seeded runs against real Postgres. Each run makes 1–8 unique movements (attributed and
  unmatched deposits of every reason, outflows, internal and cross-organization transfers, a fake
  token, a self-transfer, a non-payment), delivers them 1–3 times each, shuffled and split into
  pages through TX1, and processes them in small and concurrent batches while pages still
  arrive, with whole-range and per-destination replays in between. It then checks against a
  model: exactly the expected deposit and outflow rows, one journal entry each, exact balance
  changes per account and nothing else, every event settled, no replay divergence, one webhook
  event per deposit, and all postings summing to zero. About 100 s locally. Reproduce a failure
  with `PROPERTY_SEED=<seed> PROPERTY_RUNS=<n>` (fast-check prints the seed and the shrunk case).
  Sabotages it caught: self-transfers booked, cross-organization transfers booked as internal,
  disabled addresses credited, routing IDs looked up across vaults, duplicates posted twice, TX1
  without `ON CONFLICT`. A destination registered after a payment is not modelled; the replay
  tests in `processor.test.ts` cover it.

### 2.4 Frontend (spec §17.4)
Auth and onboarding · theme switching (persisted, no flash) · org and environment switching (URL
+ banner) · table filtering and pagination via URL · deposit detail for every status · loading,
empty, error and stale states · role-based action visibility · confirmation dialogs ·
`SecretReveal` shows once · responsive at 1024 px · keyboard-only run of critical flows ·
axe: zero violations of any severity (WCAG 2.2 A and AA) in both themes.

**Browsers (PRD NFR-10).** Every change is tested in Chromium. `nightly.yml` runs the same tests in Firefox
and in WebKit, Safari's engine; locally with `E2E_BROWSER=firefox pnpm test:e2e` (first
`pnpm --filter @centrava/web exec playwright install firefox`). Playwright's WebKit needs Ubuntu's or Debian's
libraries; on another Linux, run `playwright run-server` in an Ubuntu container and set
`PW_TEST_CONNECT_WS_ENDPOINT` to its address.

### 2.5 Reliability (spec §17.5)
Implemented with `FakeChain` / `FakeChainSource` from `@centrava/stellar/testing` (an in-memory
RPC with programmable gaps, resets, failures, latency, lagging nodes, repeated and hidden events;
P3-T06) and DB fault injection:

| Scenario | Expected |
|---|---|
| RPC outage 10 min | backoff; lag alert fires; full catch-up after recovery; no gaps |
| Slow RPC (5 s responses) | no timeouts cascade; lag grows then recovers |
| Duplicate pages / events | no duplicates |
| Out-of-order pages | processing order by `(ledger, event_id)`; same final balances |
| Worker killed at each step boundary | same final state as an uninterrupted run |
| DB transient failure / serialization error | retried; no partial writes |
| Cursor older than retention | stream halts; critical exception; no skip |
| Testnet reset (ledger goes backwards) | stream halts with `halted_reset` |
| Backlog of 100k events | processed within target time; memory bounded |
| Webhook endpoint timeout / 4xx / 5xx / 410 | retry schedule / failed / retry / auto-disable |
| Reconciliation with injected mismatch | discrepancy detected with correct diff |

**All of them pass (P10-T01).** Where each one is tested, all run by `nightly.yml`:

| Scenario | Test |
|---|---|
| RPC outage, slow RPC, duplicate pages, out-of-order events, database failures, cursor older than retention, testnet reset | `apps/indexer/test/reliability/scenarios.test.ts` |
| Backlog of 100k events | `apps/indexer/test/reliability/backlog.test.ts` |
| Any mix of repeats, orders and replays | `packages/db/test/integration/processor-property.test.ts` (5,000 random histories, a new seed each night) |
| Killed at each step boundary | `packages/db/test/integration/crash-injection.test.ts` |
| Connection lost at any point of a transaction | `packages/db/test/integration/lost-connections.test.ts` |
| Webhook endpoint failures | `apps/worker/test/integration/dispatch.test.ts`, `src/webhooks/http/safe-fetch.test.ts` (timeouts) |
| Injected reconciliation mismatch | `apps/worker/test/integration/reconciliation.test.ts` |

**The whole indexer under failure** (`pnpm test:reliability [scenarios|backlog]`, needs Docker). The harness
puts the indexer together from the same parts as the app: stream manager, ingest worker, processor and
monitor, on a real PostgreSQL with `FakeChain` as the RPC.

- **Time runs 50 times faster.** A ledger closes every 100 ms and every wait of the indexer is
  shortened by the same factor, so a 10-minute outage takes 12 seconds and the proportions stay
  those of production.
- **The books are checked exactly.** The harness keeps its own record of every payment. After each
  scenario the database must hold each one once, with its amount and customer, one balanced entry
  for each, and the right balance for every vault and customer. No event may have been charged a
  failed attempt for trouble that was not its own.
- **Times and limits.** The backlog must be worked off within an hour with less than 150 MB of heap
  growth, at 50 events per second or more. First full run in CI (2026-12-25): 18 minutes, 92
  events per second, 23 MB.

What it found, now fixed:

1. A connection lost **during** a transaction raised an error nobody handled, which would have ended
   the process (API, indexer and worker alike).
2. A transaction whose `BEGIN` failed never gave its connection back; after ten of them the service
   waited forever.
3. "Connection terminated unexpectedly" has no SQLSTATE, so the processor counted it against the
   event; after five, a good payment would have been marked `failed`.
4. During a full RPC outage no alert fired: without the network's latest ledger there is no lag. The
   gauge `centrava_indexer_dependency_up` and the alert `IndexerDependencyDown` cover it.

The first three are fixed in one place, `packages/db/src/pooled-database.ts` and `pool.ts`.

**Worker killed at each step boundary: implemented in P4-T10**
(`packages/db/test/integration/crash-injection.test.ts`, real Postgres, no hooks in production
code). A template database gets fault triggers BEFORE and AFTER every INSERT, UPDATE and DELETE
statement on every table, plus deferred triggers that fire at COMMIT; each trigger takes a number
from a sequence (sequences ignore rollbacks), so every boundary has a stable number. A fixed
workload (three pages with re-read duplicates, processing between them, an operator replay while
page 2 is still pending; ten events covering attributed and unmatched deposits, an outflow, an
internal and a cross-organization transfer, a fake token, a decode error, a non-payment, a
disabled address and a text memo) passes **222 boundaries** across TX1, TX2, replays and audit
writes. For each boundary and two modes, a fresh copy of the template (`CREATE DATABASE …
TEMPLATE`) runs the workload with a fault there, the process is thrown away, a new one runs the
workload from the start (ingest resumes from the stored cursor, the replay is requested once),
and the final state must equal the clean run: stream cursor, event statuses, deposits, outflows,
journal entries with their postings, balances, accounts, outbox, exceptions and their history,
replay requests and audit rows (generated IDs and timestamps left out).
- **crash** (SQLSTATE 57P01, what a killed connection looks like): nothing may be counted against
  the event, and the error must reach the caller.
- **error** (SQLSTATE P0001): the processor counts an attempt and retries; everything except
  `attempts` and `last_error` must match.

444 faulted runs in about 110 s. A replay's `affected_count` is left out on purpose: after a
restart the processor drains first, so the replay resets more events, with the same outcome.
`CRASH_DEBUG=<mode>:<boundary> CRASH_DEBUG_FILE=<path>` writes both final states of one run for
diffing. Sabotages caught: TX1 committing the cursor before the events (32 failing runs), the
replay request and its audit row in two transactions (6), and a dropped connection counted against
the event.

### 2.6 Performance (PRD NFR-3)
`pnpm test:performance` (needs Docker, about 3 minutes; also every night). A small database hides
slow code, so both checks run on the history of a busy business: 50,000 customers and 100,000 past
deposits with everything the processor writes for them, next to a second business of the same size.
`loadVolume` in `@centrava/db/testing` writes it as set-based SQL in seconds.

| Check | Limit | Measured (laptop, 2026-12-25) |
|---|---|---|
| Ledger close → deposit credited: a ledger every 5 s with 25 payments, the real poll intervals (`apps/indexer/test/performance`) | p95 < 10 s (NFR-3) | p50 1.2 s, **p95 2.1 s** |
| A burst of 2,000 waiting events | ≥ 40 per second | **153 per second** (before the fix: about 15) |
| 63 API reads, every list with its filters, 8 requests at once (`apps/api/test/performance`) | p95 < 250 ms each (500 in the nightly run: GitHub's machines are 2 to 3 times slower) | **p95 55 ms** over all; the slowest 172 ms |

The simulated RPC shows a ledger the moment it closes. The public testnet RPC showed 15 ledgers in a
row at most 1.4 s after their close time (V95). Measured end to end on the public testnet (V99, 122
payments, an empty database): p50 1.7 s, **p95 2.8 s**, slowest 2.8 s.

What it found, now fixed:

1. For each deposit the processor loaded **every** customer account of the business to find one.
   With two customers nobody notices; with 50,000 it booked 15 events per second.
2. `/v1/balances` read every posting of the business. It now adds up the accounts it needs from an
   index alone.
3. PostgreSQL compiled that query (JIT), which took 170 ms for 20 ms of work. Connections of our
   pools switch JIT off.
4. Filters that match few or no rows (failed deposits, reversals, dead deliveries, rare events, the
   entries of one deposit) read the whole table. Migration 0039 adds the indexes.

Known costs that still grow with the history, all inside the limit at this size: a balance adds up
all postings of the vault (20 ms for 100,000), deposit totals read every deposit of the period
(about 35 ms for 50,000), and a list limited to **old** dates walks back from the newest row (15 to 60 ms
for 100,000). Stored balance snapshots are the next step if a business reaches millions of deposits.

## 3. Test data and fixtures

- `packages/db/test/factories.ts`: typed row factories (destination, customer, deposit address,
  chain event, deposit, outflow). They return valid rows with fake values of the right shape;
  helpers that insert rows live in `packages/db/test/support/`.
- `packages/stellar/test/fixtures/*.json`: **recorded real RPC responses** with source network,
  ledger, date and SDK version. Never hand-edited. Re-recorded only through a script.
- Seeds for local dev (`pnpm db:seed`, `packages/db/src/seed.ts`): one demo org with clearly
  labelled sample data, fixed IDs, idempotent. Its addresses are derived with the Stellar SDK, so
  they are valid, but the sample vault is not deployed.

## 4. CI layout (GitHub Actions)

```
ci.yml (on PR + main)
├── setup (pnpm cache, turbo cache)
├── lint + typecheck + unit + property         ← fast lane, required
├── integration-db (Testcontainers)            ← required
├── migrations (fresh DB, drift, upgrade from previous version with seed data) ← required
├── chain-integration (stellar quickstart: chain tests, then Playwright with axe) ← required
├── api-e2e (+ cross-tenant suite)             ← required
├── contracts (cargo fmt/clippy/test)          ← required when contracts change
├── openapi-diff (breaking change detector)    ← required
├── security (gitleaks, OSV/pnpm audit, cargo-audit) ← required
└── build images (no push on PR)
nightly.yml: reliability scenarios, 100k backlog, 5,000 random histories, crash injection, webhooks and reconciliation
             (planned: contract fuzzing; a testnet smoke test, with the deployment in P10-T04)
codeql.yml, scorecard.yml: scheduled + PR
```
