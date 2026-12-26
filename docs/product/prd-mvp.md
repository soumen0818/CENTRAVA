# PRD — Centrava MVP (Testnet) and Beta

> **Status:** Draft for founder approval · **Updated:** 2026-12-15
> **Related:** [vision](vision.md) · [spec review](../discussion/spec-review.md) · [implementation plan](../plan/implementation-plan.md)

## 1. Goal

Prove the complete deposit lifecycle on **Stellar Testnet**, end to end, with industry-grade
correctness: **Route → Detect → Verify → Attribute → Record → Notify → Reconcile → Investigate**.
A separate sample application must integrate it using only public docs, API and SDK.

## 2. Release slices

| Slice | Contents | Audience |
|---|---|---|
| **MVP** (Phases 0–10) | W-address strategy, one or more vault destinations per org, customers, deposit addresses, indexer (in + out flows), double-entry ledger, unmatched deposits and exceptions, webhooks, reconciliation, dashboard, API keys, TypeScript SDK, docs site, sample app | Founder demo, design partners on testnet |
| **Beta** (Phase 11) | M-address + memo-ID strategies (G-account destinations), manual attribution workflow, payout recording, CSV exports, scheduled reconciliation, email alerts, backfill source | Pilot customers (testnet, then mainnet after the gate) |
| **Mainnet gate** (Phase 12) | Readiness checklist (security reviews, contract review, runbooks, legal) | Pilots with real value |

## 3. Requirements

Priorities use MoSCoW: **M** = Must (MVP), **S** = Should (MVP if time allows, else Beta),
**B** = Beta, **L** = Later.

### 3.1 Workspace and access

| ID | Requirement | P |
|---|---|---|
| FR-ORG-1 | A user can sign up with email + password, verify their email and sign in. | M |
| FR-ORG-2 | A user can create an organization; the creator becomes `owner`. | M |
| FR-ORG-3 | Every organization has two isolated environments, `testnet` and `mainnet`. `mainnet` is disabled behind a feature flag until the mainnet gate. | M |
| FR-ORG-4 | Owners and admins can invite members by email and assign roles: `owner`, `admin`, `developer`, `operator`, `viewer`. | M |
| FR-ORG-5 | Roles are enforced server-side on every API route and UI action (permission matrix in `security/security-architecture.md`). | M |
| FR-ORG-6 | Users can enable TOTP two-factor authentication; owners can require it for the organization. | S |
| FR-ORG-7 | Password reset and session management (list and revoke sessions). | M |
| FR-ORG-8 | Passkeys. | L |

### 3.2 Destinations (business-owned receiving addresses)

| ID | Requirement | P |
|---|---|---|
| FR-DST-1 | An admin can register a **vault contract destination** by `C…` address on an environment. Centrava verifies that the contract exists on that network. | M |
| FR-DST-2 | Centrava provides an open-source **vault contract template** and a CLI/script to deploy it with the business's own admin key. | M |
| FR-DST-3 | Each destination has an **asset allow-list** (SAC contract IDs + display metadata). | M |
| FR-DST-4 | A destination can be paused for *new address allocation* (does not stop watching). | S |
| FR-DST-5 | Register a **Stellar account destination** (`G…`) for M and memo strategies. | B |

### 3.3 Customers and deposit addresses

| ID | Requirement | P |
|---|---|---|
| FR-CUS-1 | Create, list, retrieve and update customers with `external_ref` (unique per org + environment) and free-form `metadata` (no PII required). | M |
| FR-CUS-2 | Create a deposit address for a customer on a destination. The server allocates a **random routing ID** in [1, 2^63−1], unique per destination, and returns the encoded address. Idempotent with `Idempotency-Key`. | M |
| FR-CUS-3 | Deposit addresses persist: `strategy`, `destination_id`, `routing_id`, `encoded_address`, `encoding_version`, `status`. They are never reused for another customer. | M |
| FR-CUS-4 | A deposit address can be **disabled**. Deposits still arriving to it are recorded and raised as exceptions, never silently credited or dropped. | S |
| FR-CUS-5 | Customer detail shows deposit addresses, deposits and ledger balances per asset. | M |

### 3.4 Indexing and deposits

| ID | Requirement | P |
|---|---|---|
| FR-IDX-1 | The indexer ingests SAC `transfer` and `mint` events involving watched destinations (inbound **and** outbound) from Stellar RPC. | M |
| FR-IDX-2 | Raw events are persisted unchanged, together with the cursor, in one database transaction. | M |
| FR-IDX-3 | Deposits are unique on `(network, tx_hash, operation_index, event_index)`, enforced by a database constraint. Replays never create duplicates. | M |
| FR-IDX-4 | The indexer resumes from its durable cursor after a restart and loses no events within the RPC retention window. | M |
| FR-IDX-5 | If the cursor falls outside the RPC retention window, the indexer **halts** that stream and raises a critical `indexer_gap` exception. It never skips. | M |
| FR-IDX-6 | Operators with permission can trigger a **replay** for a ledger range. Replays are audited. | S |
| FR-IDX-7 | Indexer health is visible: last processed ledger, network latest ledger, lag, error count. | M |
| FR-IDX-8 | Backfill from an archive source for ranges older than RPC retention. | B |

### 3.5 Attribution, ledger and exceptions

| ID | Requirement | P |
|---|---|---|
| FR-LED-1 | A valid inbound transfer with a known routing ID is **attributed** and credited to the customer's liability account in the same transaction as the deposit insert. | M |
| FR-LED-2 | Inbound transfers with no routing ID, an unknown routing ID, or a disabled address are **unmatched**. They are posted to the destination's suspense account and create an exception. | M |
| FR-LED-3 | Inbound transfers of non-allow-listed assets are recorded and raise an `unsupported_asset` exception. They are not credited to a customer. | M |
| FR-LED-4 | Outbound transfers from a destination are posted to `unclassified_outflow`. | M |
| FR-LED-5 | Every journal entry balances to zero per asset. This is enforced in the database and covered by property-based tests. | M |
| FR-LED-6 | Ledger entries are immutable (no UPDATE or DELETE). Corrections are new entries with actor, reason and reference. | M |
| FR-LED-7 | Customer and organization balances are derived from postings. Any cached projection must be reproducible from postings. | M |
| FR-LED-8 | An operator can **manually attribute** an unmatched deposit to a customer (suspense → customer), with a required reason. Owner/admin approval is required above an org-configured threshold. | B |
| FR-LED-9 | Classify unclassified outflows (customer withdrawal / treasury / refund) via API and UI. | B |
| FR-EXC-1 | Exceptions list with type, severity, status (`open`, `investigating`, `resolved`, `dismissed`), linked records and a resolution trail. | M |

### 3.6 Reconciliation

| ID | Requirement | P |
|---|---|---|
| FR-REC-1 | Run a reconciliation for a destination + asset at a specific ledger sequence: on-chain balance vs ledger `vault_holdings` balance. | M |
| FR-REC-2 | Verify the accounting identity: `vault_holdings = Σ customer_liability + suspense + unclassified_outflow (signed)` per asset. | M |
| FR-REC-3 | Show the run history, matched totals and discrepancies. A discrepancy creates an exception. | M |
| FR-REC-4 | A deliberately introduced mismatch (test fixture) is detected. | M |
| FR-REC-5 | Scheduled reconciliation (e.g. hourly) + alert on discrepancy. | B |
| FR-REC-6 | Export runs and ledger to CSV. | B |

### 3.7 Developer platform

| ID | Requirement | P |
|---|---|---|
| FR-DEV-1 | Create, list and revoke API keys scoped to org + environment + permission set. The secret is shown exactly once. | M |
| FR-DEV-2 | REST API under `/v1` documented by OpenAPI 3.1, generated from the code's schemas, and published on the docs site. | M |
| FR-DEV-3 | Configure webhook endpoints (URL, subscribed event types). The secret is shown once, and can be rotated with an overlap window. | M |
| FR-DEV-4 | Webhooks are signed per the Standard Webhooks spec, retried with exponential backoff + jitter, dead-lettered after the retry schedule, and manually retryable. | M |
| FR-DEV-5 | Delivery log per endpoint: attempts, status codes, latency, truncated response body. | M |
| FR-DEV-6 | **Event log** API and UI: every event emitted for the environment. | M |
| FR-DEV-7 | TypeScript SDK (`@centrava/sdk`): customers, deposit addresses, deposits, balances, webhook verification. | M |
| FR-DEV-8 | Testnet helper ("Send test deposit"): fund a testnet sender and send a SAC transfer to a chosen deposit address from the dashboard. | S |
| FR-DEV-9 | Quick start guide: signup → first credited deposit in under 15 minutes. | M |
| FR-DEV-10 | Sample merchant app in `examples/` that receives webhooks and verifies signatures. | M |

### 3.8 Audit and security

| ID | Requirement | P |
|---|---|---|
| FR-AUD-1 | Audit log for all sensitive actions (list in `security/security-architecture.md`), viewable by owner and admin. | M |
| FR-AUD-2 | The audit log is append-only and never contains secrets. | M |
| FR-SEC-1 | Rate limits per API key and per IP. | M |
| FR-SEC-2 | Sensitive actions require confirmation (re-type name or re-authenticate). | M |

## 4. Non-functional requirements

| ID | Requirement |
|---|---|
| NFR-1 Correctness | Zero duplicate credits under replay, restart, concurrent workers and duplicate RPC pages. Proven by tests. |
| NFR-2 Precision | No floating-point anywhere in the money path. Amounts are `NUMERIC(39,0)` / `bigint` / decimal strings in JSON. |
| NFR-3 Latency | p95 ledger-close → deposit credited < 10 s on testnet with a healthy RPC. |
| NFR-4 Isolation | Tenant and environment isolation enforced in services **and** by PostgreSQL RLS; cross-tenant tests in CI. |
| NFR-5 Availability | Workers recover automatically from RPC and database outages. No manual cursor surgery is needed within the retention window. |
| NFR-6 Accessibility | WCAG 2.2 AA for the dashboard: keyboard navigation, contrast, focus states, status not conveyed by colour alone. |
| NFR-7 Security | OWASP ASVS L2 as the target checklist. Secrets never logged. Dependencies scanned in CI. |
| NFR-8 Observability | Structured JSON logs with `request_id` / `trace_id`; metrics for lag, processing errors and webhook success; health endpoints. |
| NFR-9 Portability | Runs with `docker compose up` on a laptop with plain PostgreSQL. No proprietary cloud dependency is required. |
| NFR-10 Browser support | Latest two versions of Chrome, Firefox, Safari and Edge. Desktop-first, responsive down to 1024 px, read-only usable on mobile. |

## 5. Key user stories (MVP)

1. *As a developer*, I create a testnet API key, call `POST /v1/customers` and
   `POST /v1/deposit-addresses`, and get a `W…` address I can show my user.
2. *As a developer*, when my user pays that address, I receive a `deposit.credited` webhook
   within seconds. I verify its signature with the SDK and credit my user in my own database,
   safely, even if the webhook arrives twice.
3. *As an operator*, I open **Deposits**, filter by `unmatched` and open one. I see the
   transaction hash, the sender, the amount with units, why it is unmatched, and the evidence.
4. *As an operator*, I run a reconciliation and see that on-chain holdings equal the ledger. If
   they do not, I see exactly which component differs.
5. *As an admin*, I revoke a leaked API key. It stops working immediately, and the audit log
   shows who revoked it and when.

## 6. Out of scope (MVP)

Mainnet funds; Centrava-executed withdrawals; multi-chain; billing; SSO/SAML; CAP-87; mobile
apps; SDKs other than TypeScript; compliance certification of any kind.

## 7. Definition of Done (MVP)

Spec §22 checklist, extended. All items MUST be true and demonstrated in a recorded demo.
**Met on 2026-12-26:** the evidence for each is in [MVP acceptance](mvp-acceptance.md).

- [x] Organization, environment, destination, customer and deposit address can be created through UI and API.
- [x] The W address decodes back to the intended contract and routing ID (unit + testnet-verified fixtures).
- [x] A testnet SAC transfer to the address is detected, validated (network, contract, asset, successful tx) and credited to the right customer.
- [x] Replaying the same ledger range creates no duplicate deposit, posting or webhook event.
- [x] Killing the indexer mid-stream and restarting it loses and duplicates nothing.
- [x] A transfer with an unknown routing ID appears as unmatched, posted to suspense, with an exception.
- [x] An outflow from the vault is captured; reconciliation passes after it.
- [x] A deliberately introduced mismatch is detected by reconciliation.
- [x] The sample app receives and verifies a signed webhook; a retried delivery keeps the same event ID.
- [x] Tenant-isolation and API-key-scope tests pass in CI.
- [x] No secrets in the repo (gitleaks in CI); `.env.example` only.
- [x] Testnet is unmistakable in the UI; no copy implies production readiness.
- [x] A new developer can follow `local-development.md` and the quick start to a first credited deposit.
