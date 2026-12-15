# Spec Review — Corrections, Improvements and Founder Decisions

> **Reviewed:** the founder's master specification (1,809 lines; private research document, not
> published in this repository; section references such as "spec §7" point to it) · **Date:** 2026-12-15
> **Reviewer:** Claude (implementing agent)
> **Purpose:** Before any code is written, record (1) what the research got right, (2) facts that
> have changed or were wrong, (3) design gaps, and (4) decisions only the founder can make.

The research is strong. Its instincts are those of an industry-grade financial system, not a
hackathon project: append-only ledger, database-level idempotency, explicit states, honesty about
claims, and "the core is not the address". Most of the spec carries forward unchanged. This
document covers only what should change, and why.

---

## Part A — Verified facts that update the spec

All items below were checked against primary sources on 2026-12-15. Sources are listed in
[`../research/verification-log.md`](../research/verification-log.md).

### A1. CAP-84 is implemented and live on Mainnet ✅

- CAP-0084 is `Status: Implemented`, `Protocol version: 30`.
- Protocol 30 ("Bell") went live on **Testnet on 2026-11-03** and on **Mainnet on 2026-11-23**
  (validator vote at 17:00 UTC).
- **Impact:** The spec rightly said "do not hard-code status". We can now plan with confidence:
  W addresses work on both networks. MVP stays Testnet-only for safety reasons, not protocol
  reasons.

### A2. The SDK "leads" in §5.2 are real, with exact signatures ✅

Verified by reading the type declarations of `@stellar/stellar-sdk@17.5.0` (latest, released
2026-12-02). SDF's upgrade guide says **v17.4.0 is the minimum** for W-address support; v16.x
decodes Protocol 30 ledgers but does not handle W.

| Spec lead | Actual API in 17.5.0 |
|---|---|
| `encodeMuxedContractAddress()` | `encodeMuxedContractAddress(contractId: string /* C… */, id: string /* uint64 decimal */): string /* W… */` |
| `decodeMuxedContract()` | `StrKey.decodeMuxedContract(address: string): Uint8Array` (40 bytes: 32-byte contract id + 8-byte big-endian id) |
| `Address.muxedContract()` | `Address.muxedContract(buffer: Uint8Array): Address`; `Address#type` returns `"muxedContract"` |
| — (new) | `StrKey.isValidMuxedContract(address)`, `extractBaseAddress(address)` (W→C, M→G) |

> Note: the muxed ID is passed as a **decimal string**, not a JS number. A JS `number` loses
> precision above 2^53. This matters, and the plan pins it with tests.

### A3. ⚠️ W addresses can only be paid through a Soroban `transfer` call

CAP-84 states: *"A muxed contract destination can only originate from an invocation of the
Stellar Asset Contract `transfer` function."* Classic `Payment` / `PathPayment` operations cannot
target a W address.

**Why this matters a lot:** Most deposits to a business come from **centralized exchanges and
mainstream wallets**. Today they send classic payments to `G…` addresses, with a memo or an
`M…` address. SDF's own upgrade guide tells exchanges to *"add support for withdrawing to muxed
contract addresses"*, which means that support is **not there yet**. The network has supported
W addresses for only about three weeks.

If Centrava offers **only** W addresses, many of a business's end customers will be unable to
deposit from their exchange account, or worse, will try and fail. This is the single largest
product risk in the spec.

**Recommendation (see B2 and ADR-0004):** Keep W addresses as the flagship, modern path. Treat
**muxed-account (M…) and memo-ID routing** as first-class strategies too. This costs little,
because of A4.

### A4. CAP-67 gives us one unified event stream for every routing method ✅

Since Protocol 23, classic operations emit the same `transfer` / `mint` events as Soroban, and
the routing ID lands in the **same field**:

| Routing method | How the customer pays | Event `to` topic | `data.to_muxed_id` |
|---|---|---|---|
| **W address** (CAP-84) | Soroban SAC `transfer` | the vault `C…` | `u64` |
| **M address** (SEP-23) | classic payment or SAC transfer | the base `G…` | `u64` |
| **G + MEMO_ID** | classic payment with memo | the `G…` | `u64` (from memo) |
| G + MEMO_TEXT | classic payment with text memo | the `G…` | `string` |
| G + MEMO_HASH/RETURN | classic payment | the `G…` | `bytes` |

So the spec's diagram of a "Unified Deposit Indexer" with pluggable routing strategies (§5.5) is
not only good architecture. **The protocol now supports it natively.** One decoder can read
`to` and `to_muxed_id` from every SAC transfer, whatever the routing method.

> Precedence rule (CAP-67): if both an M destination and a memo are present, the M id wins.

### A5. Stellar has fast, deterministic finality, so "confirmations" work differently

Stellar uses SCP (Stellar Consensus Protocol). Once a ledger closes, it is final. There are no
block re-organisations and no "wait N blocks" rule as on Bitcoin or Ethereum. Ledgers close
roughly every 5–6 seconds. *(Close time to be measured, and SDF's finality statement to be
cited, in P0.)*

**Impact on §6.5 states:** For Stellar, `observed` and `confirmed` happen at the same moment.
RPC only serves events from closed ledgers. We keep both states in the model because future
chains will need them, but the Stellar confirmation policy is "included in a closed ledger, in
a successful transaction". The "configurable confirmation policy" becomes a per-network setting,
not a per-business setting.

### A6. RPC event history is bounded, which needs a gap and backfill plan

- `getEvents` retention defaults to **120,960 ledgers (about 7 days)**. Each RPC operator
  configures its own value. `getHealth` reports the actual window.
- Limits: **max 5 filters per request, max 5 contract IDs per request**, 1–4 topic segments per
  filter, `*` (one segment) and `**` (trailing, zero or more). Page `limit` is 1–10,000.
- SDF runs a public **Testnet** RPC (`https://soroban-testnet.stellar.org`) but lists **no
  public Mainnet RPC**. Mainnet requires a provider (19 are listed) or our own node.

**Gap in spec:** §8.1 says "resume from the last committed cursor". If the indexer is down
longer than the provider's retention window, the cursor points to data that no longer exists,
and deposits are **silently missed**. The design MUST:
1. detect this condition (cursor ledger < `oldestLedger`) and raise a critical alert;
2. never skip forward silently;
3. have a backfill path from full history: an RPC archive provider, Galexie/data lake, or our
   own RPC with longer retention. This path is deferred until after the MVP, but designed now.

### A7. Library versions moved on, and TypeScript 7 needs care

Latest stable versions on 2026-12-15 include Next.js 16.5, NestJS 12.7, Tailwind 4.3, Zod 4.6,
Drizzle 0.45, Node.js 26 LTS and soroban-sdk 30.0.0. **TypeScript 7.0** (the new Go-based native
compiler) is now `latest`, but the NestJS CLI still depends on **TypeScript ~6.0**. NestJS
depends on legacy decorators and `emitDecoratorMetadata`. We pin **TypeScript 6.0.x**
repo-wide until NestJS officially supports TS 7 (ADR-0014). Full version table:
[`../engineering/tech-stack.md`](../engineering/tech-stack.md).

### A8. The palette fails accessibility for status text

Computed WCAG 2.x contrast ratios on the spec's light theme (AA needs **4.5:1** for normal
text):

| Token | On white | Verdict |
|---|---|---|
| Emerald `#16A078` (as text) | 3.32 | ❌ fails |
| Amber `#E5A33D` (as text) | 2.18 | ❌ fails badly |
| Danger `#D94B55` (as text) | 4.13 | ❌ fails |
| White text on Emerald button | 3.32 | ❌ fails |
| Slate `#64748B` on Elevated `#F1F5F9` | 4.34 | ❌ fails (passes on white: 4.76) |

**Fix (no brand change):** keep the brand colours for fills, icons and charts. Add darker
**text variants** per theme, for example light-theme emerald text `#0E7A5B` (5.31) and amber
text `#9A6206` (5.09). Full corrected token set:
[`../design/design-system.md`](../design/design-system.md).

---

## Part B — Design improvements (recommended changes)

### B1. ⚑ Be **non-custodial by default**: Centrava never holds keys or funds

**The spec is ambiguous.** It mentions "one controlled vault contract", "operator controls" and
`/v1/withdrawals`, which implies Centrava itself might control the vault and move money.

If Centrava controls keys that move customer funds, Centrava becomes a **custodian**. In most
jurisdictions that brings money-transmitter or VASP licensing, insurance, audits and liability.
It also turns Centrava's servers into a target for theft.

**Recommendation:** Centrava is a **read-and-account layer**, like an accounting system attached
to a bank account the business owns:
- The **business owns the destination**: their vault contract (deployed from Centrava's
  open-source template, with *their* keys as admin) or their existing `G…` account.
- Centrava **watches** that destination, **allocates routing IDs**, **attributes**, **records**,
  **notifies** and **reconciles**. It never signs transactions that move funds.
- Withdrawals and payouts are executed by the business. Centrava *records* them, for example
  through a "record payout" API, and reconciles them against chain evidence. A "Centrava builds an
  unsigned transaction; the business signs it" flow can come later.

This makes the security model, the legal model and the open-source story much simpler, and it
fits the positioning: *"infrastructure, not a wallet or custodian"*. **ADR-0003. Founder
decision.**

### B2. ⚑ Support three routing strategies, not one

Following A3 and A4:

| Strategy | Destination | Strength | Weakness | Proposed phase |
|---|---|---|---|---|
| `stellar.muxed_contract` (W) | business's vault contract | programmable custody (pause, multisig policy), modern | sender must support Soroban SAC `transfer` to W, which is very new | **MVP (go/no-go proof)** |
| `stellar.muxed_account` (M) | business's `G…` account | widely supported since 2021 (e.g. Kraken) | custody is a plain account (still multisig-capable) | **Beta, before pilots** |
| `stellar.memo_id` (G + memo) | business's `G…` account | supported everywhere | users forget or mistype memos | **Beta, before pilots** |

Because of CAP-67, strategies 2 and 3 share the decoder, ledger, webhooks and UI with
strategy 1. The extra cost is mostly a different destination type plus tests. **ADR-0004.
Founder decision:** confirm W-only for the MVP proof, with M and memo added before any pilot
customer.

### B3. Allocate **random sparse routing IDs**, not sequential ones

The spec's example uses IDs 1001, 1002. With sequential IDs, a customer who mistypes one digit
of a memo, for example `1002` instead of `1001`, **credits another real customer**. That is a
silent mis-attribution and the worst failure a deposit system can have.

**Recommendation:** allocate random IDs from `[1, 2^63−1]` (63 bits, so they fit PostgreSQL
`BIGINT`). A typo then almost certainly hits an unallocated ID and becomes a visible
**unmatched** deposit, not a wrong credit. W and M addresses also carry checksums. **ADR-0004.**

### B4. Deposit addresses are **asset-agnostic**, so routes have no `asset_id`

A W or M address identifies *where* funds go, not *which token*. Any SAC token can be sent to the
same address. The spec puts `asset_id` on `deposit_routes` (§9.2). Instead:
- one deposit address per (customer, destination);
- an **asset allow-list** per destination;
- deposits of non-allow-listed assets are recorded as evidence and raised as an
  `unsupported_asset` exception, never silently dropped. The funds really are on-chain.

### B5. Use **true double-entry** accounting, with suspense and reconciliation built in

The spec says "append-only debit/credit records" (§9.4). We make it strict double-entry: every
journal entry has postings that **sum to zero per asset**, enforced in the database. Accounts:

- `vault_holdings:{destination}:{asset}`: asset side, mirrors on-chain holdings
- `customer_liability:{customer}:{asset}`: what the business owes each customer
- `suspense:{destination}:{asset}`: unmatched deposits waiting for investigation
- `unclassified_outflow:{destination}:{asset}`: chain outflows not yet explained

An **unmatched deposit is still posted**, to suspense, so the books always match the chain.
Manual attribution is a new journal entry from suspense to the customer, never an edit.
Reconciliation then becomes a precise equation (see
[`../architecture/ledger-and-reconciliation.md`](../architecture/ledger-and-reconciliation.md)).
**ADR-0007.**

### B6. Index **outflows** too, or reconciliation can never pass

The spec indexes deposits only. When the business moves funds out of its vault, which it will,
the on-chain balance drops while Centrava's ledger does not, and every reconciliation shows a
false discrepancy. The indexer MUST also capture `transfer` events where `from` is a watched
destination. It posts them to `unclassified_outflow`, and the business can classify them, for
example as a customer withdrawal or a treasury sweep.

### B7. Store raw evidence and the cursor in **one** transaction

§8.3 says "commit data, then advance cursor". That works, but leaves a window where data is
committed and the cursor is not. Better: the ingest stage writes **raw events + cursor in the
same database transaction**. A separate processing stage turns raw events into deposits and
ledger postings, idempotently. Each stage is then crash-safe on its own, and a replay is just
"mark these raw events unprocessed". **ADR-0005.**

### B8. Use a **transactional outbox** for webhooks, and Postgres for jobs (no Redis in MVP)

Webhook events are written to an `outbox` table **in the same transaction** as the ledger
posting. A webhook can then never be sent for a posting that rolled back, and a committed posting
can never miss its webhook. Jobs run on PostgreSQL (`pg-boss`, using `SKIP LOCKED`). That means
one fewer service to operate and self-host. Redis and BullMQ stay an option for later scale.
**ADR-0008.**

### B9. Adopt the **Standard Webhooks** specification instead of inventing a format

§11.2 asks for HMAC-SHA256 with timestamp and event ID, and a documented header format. The open
[Standard Webhooks](https://www.standardwebhooks.com/) spec does exactly this: `webhook-id`,
`webhook-timestamp` and `webhook-signature` headers, `whsec_` secrets, and support for rotating
multiple signatures. It has verification libraries in many languages, so integrators do not have
to trust our hand-written crypto. Also added, and missing from the spec: **SSRF protection** for
user-supplied webhook URLs. **ADR-0010.**

### B10. Prefer **plain PostgreSQL** (Supabase optional) and **self-hosted auth**

For an *open-source* product, self-hosting must be easy. Depending on Supabase-specific services
(Supabase Auth, PostgREST, Supabase RLS conventions) would force every self-hoster onto
Supabase.

- System of record: **PostgreSQL 17+**, any host. Supabase is a fine managed host for our cloud.
  ADR-0006.
- Dashboard authentication: **Better Auth**, an open-source TypeScript library with an
  organizations plugin, 2FA and passkeys. It runs inside our API and stores data in our database.
  ADR-0009. **Founder decision.**
- Defence in depth: PostgreSQL **RLS** keyed on a per-request `app.org_id` setting, in addition
  to service-layer tenant checks (§9.5 already asks for both).

### B11. Rename one process, add one app, move the database package

- `apps/webhook-worker` becomes **`apps/worker`**. It also runs reconciliation and housekeeping
  jobs. Webhooks remain an isolated module.
- Add **`apps/docs`**: a public documentation site (Fumadocs). API reference is generated from
  OpenAPI.
- Move `database/` to **`packages/db`**, so the API, indexer and worker import one schema.
- Add **`examples/`**: a sample merchant integration (spec §18, Week 4).

### B12. Plan in phases with exit criteria, not "4 weeks"

The 4-week plan assumes 2–3 developers. Here we have one founder plus an AI agent, and no
deadline. The new plan
([`../plan/implementation-plan.md`](../plan/implementation-plan.md)) uses **phases with explicit
exit criteria**. It keeps the spec's critical **Day-3 go/no-go protocol proof** as Phase 0.

### B13. Smaller items

| # | Spec | Change | Why |
|---|---|---|---|
| a | `BIGINT`/`NUMERIC` for amounts | **`NUMERIC(39,0)`** raw units; `bigint` in TS; **string** in JSON | SEP-41 amounts are `i128`, larger than `BIGINT`. JSON numbers lose precision. |
| b | Generic IDs | **Prefixed, sortable IDs** (`cus_…`, `dep_…`, TypeID / UUIDv7) | Readable in logs; index-friendly; prevents mixing up ID types |
| c | API keys "Bearer" | `ck_test_…` / `ck_live_…` prefix + checksum; HMAC-SHA256 hash with server pepper | Enables GitHub secret-scanning; test and live keys are obvious; fast verification |
| d | Errors "stable codes" | **RFC 9457 Problem Details** + stable `code` + `request_id` | Industry standard error shape |
| e | Idempotency keys | IETF `Idempotency-Key` header semantics, stored 24 h | Standard behaviour that clients already understand |
| f | `deposit.ledger_posted` webhook | **`deposit.credited`** (and `deposit.unmatched`, `deposit.attributed`) | "Credited" is what integrators act on; ledger internals stay internal |
| g | Testnet / Production switch | **Testnet / Mainnet** environments, Stripe-style test-mode isolation | Names match the Stellar networks exactly; data never mixes |
| h | Monitoring "Sentry" | **OpenTelemetry + Prometheus metrics + Pino**; Sentry optional | Vendor-neutral, which self-hosters need |
| i | Vault interface | Build on **OpenZeppelin Stellar Contracts** (access control, pausable, upgradeable) *(verify version in P0)* | Reviewed building blocks instead of hand-written admin logic (spec open decision #6) |
| j | Deposits only from W | Also handle `mint` events (issuer → W) | CAP-84: issuer transfers emit `mint`, not `transfer` |

---

## Part C — ⚑ Decisions needing the founder

The plan proceeds with the **recommended** option. Each can be changed cheaply now and
expensively later.

| # | Decision | Recommended | Alternatives | ADR |
|---|---|---|---|---|
| **D1** | Custody model (✅ **confirmed** by founder 2026-12-16) | **Non-custodial**: business owns vault and keys; Centrava watches and accounts | Centrava-operated custodial vault | 0003 |
| **D2** | Routing strategies (✅ **confirmed** by founder 2026-12-16) | **W in MVP; M + memo before pilots** | W only; all three in MVP | 0004 |
| **D3** | Open-source license (⏸ **deferred** by founder 2026-12-15; decide before the repo goes public) | **AGPL-3.0** for apps (api, indexer, worker, web) + **Apache-2.0** for libraries (SDK, contracts, `packages/stellar`) | Apache-2.0 everywhere; MIT everywhere | 0013 |
| **D4** | Dashboard auth (✅ **confirmed** by founder 2026-12-15) | **Better Auth** (self-hosted, in our DB) | Supabase Auth; Auth.js; Clerk (SaaS) | 0009 |
| **D5** | Hosting for our cloud | Fly.io or Railway for services + Supabase or Neon for Postgres | AWS (ECS + RDS); a single VPS with Docker Compose | — (Phase 10) |
| **D6** | Brand clearance | Run trademark/domain checks before public launch, not before coding | — | — |

**Why AGPL + Apache (D3)?** AGPL means anyone who runs a modified Centrava *as a service* must
publish their changes. That protects the project from a larger company simply re-hosting it.
Libraries that integrators embed in *their* code (the SDK, the contract template) use permissive
Apache-2.0, so no business is put off. Supabase, Cal.com and others use similar splits.
Apache-2.0 everywhere maximises adoption but gives no protection. *Not legal advice; confirm with
counsel before the first public release.*

---

## Part D — What stays exactly as in the spec

- Product promise, positioning, non-goals, "do not claim" lists (§1, §2.2, §4.3, §16.4).
- Validation targets: 10 interviews, 5 with the pain, 3 pilot interests, 1–2 commitments (§3.5).
- Three independent processes and their trust boundaries (§6.2–6.3).
- Financial UX rules (§14.5) and engineering rules (§19). These become checklists in the
  playbook.
- CAP-87 / ML-DSA is **not** in the MVP (§5.3).
- NestJS, Next.js App Router, Tailwind + shadcn/ui, Drizzle, TanStack, Playwright, pnpm, Docker,
  GitHub Actions.
- Definition of Done (§22). It is now the Phase 10 exit criteria.

## Part E — Opportunities worth knowing about

- **Stellar Community Fund (SCF).** SDF funds open-source Stellar infrastructure through grants.
  An open-source, CAP-84-native deposit and reconciliation layer is a natural candidate. Check
  current SCF rounds and criteria before applying.
- **Being early to CAP-84.** W addresses are three weeks old on Mainnet. Good open-source tooling
  (the codec package, a vault template, the indexer) can become the reference implementation,
  which builds trust and distribution. The spec is right that this is **not a moat**, but it is a
  credible starting wedge.
