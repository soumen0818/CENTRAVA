# Product Vision

> **Owner:** Founder · **Status:** Accepted direction, pending customer validation · **Updated:** 2026-12-15

## 1. One sentence

Centrava is the open-source operational layer between blockchain activity and a business's
internal financial system. It turns raw on-chain transfers into **attributed, recorded,
notified and reconciled** deposits.

## 2. Why this should exist

Every business that accepts stablecoin or token deposits rebuilds the same fragile machinery:

1. a way to tell **which customer** sent each payment (memos, addresses, routing IDs);
2. a **watcher** that reads the chain without missing or double-reading events;
3. an **internal ledger** that credits each customer exactly once;
4. **notifications** to the rest of their system;
5. **reconciliation**, meaning proof that "what we owe customers" matches "what we hold";
6. an **operations console** for when things go wrong: unmatched, duplicated or missing
   deposits.

Each of these is easy to build badly and hard to build correctly. Getting it wrong costs real
money: double credits, lost deposits, support tickets and failed audits. Building it correctly
takes months of specialist work that has nothing to do with the business's actual product.

**Centrava's bet:** a focused, trustworthy, open-source implementation of this lifecycle beats
every team rebuilding it in-house, and beats closed platforms that are too broad, too expensive
or too opaque for the job.

## 3. Why now, and why Stellar first

- **Stellar is built for payments and stablecoins.** It has native assets (USDC, EURC and
  others), low fees, and finality in seconds.
- **Protocol 30 (Nov 2026) added CAP-84 muxed contract addresses (W…).** A smart-contract vault
  can now give each customer its own deposit address without deploying a contract per customer.
  This makes programmable, policy-controlled vaults practical for deposit flows for the first
  time.
- **Protocol 23 (CAP-67) unified asset events.** Every payment, classic or Soroban, now produces
  one consistent event format. A single indexer can serve W addresses, M addresses and memo
  routing.
- The ecosystem around W addresses is **brand new**. Good open tooling here can become the
  reference implementation.

## 4. Who it is for

### Primary segments (to validate; not confirmed customers)

| Segment | Their pain | What they need from Centrava |
|---|---|---|
| Stellar wallet and fintech app developers | Building deposit attribution and ledgers distracts from their product | API + SDK + webhooks that "just work" on testnet first |
| Payment services / PSPs accepting USDC on Stellar | Manual reconciliation, unmatched memo deposits | Unmatched-deposit operations, reconciliation reports |
| Exchanges / brokerages listing Stellar assets | High volume, strict correctness, audit pressure | Idempotent processing, evidence trail, exportable ledger |
| Stablecoin treasury / B2B payment workflows | Proving holdings match liabilities | Continuous reconciliation and audit log |

### Personas (users inside a customer business)

- **Dev — the integrator.** Wants a quick start that works in 15 minutes, honest error messages,
  a sandbox, and webhooks they can verify. Judges us by our docs and API design.
- **Ops — the finance or operations operator.** Wants to see what arrived, what is stuck and what
  needs action. Never wants to read a hex string without context. Judges us by clarity and by
  whether the numbers match.
- **Admin — the workspace administrator.** Wants control: who has access, which keys exist, what
  changed and who changed it. Judges us by security and auditability.

## 5. How Centrava is different

We do **not** claim to be first or unique. Fireblocks, Tatum, Coinbase Developer Platform,
Circle, Alchemy webhooks and others cover parts of this space. Our differentiation hypotheses, to
be tested in customer discovery:

1. **Stellar-native depth over multi-chain breadth.** First-class support for W addresses, M
   addresses and memo routing, built on CAP-67 unified events. Broad multi-chain platforms treat
   Stellar as one of dozens of chains.
2. **The full lifecycle, not just notifications.** Node and webhook providers stop at "an event
   happened". Custody platforms are heavy and expensive. Centrava covers route → attribute →
   double-entry ledger → reconcile → investigate.
3. **Non-custodial.** Centrava never holds keys or funds. The business keeps custody, and
   Centrava provides intelligence and accounting. This lowers the trust barrier, and it lowers
   regulatory exposure for both parties.
4. **Open source and self-hostable.** Businesses can audit exactly how their money is counted,
   run it themselves, or use our hosted cloud. For financial infrastructure, transparency builds
   trust.
5. **Operational honesty in the UX.** Explicit states, visible exceptions, evidence for every
   number, and no "success" until the ledger says so.

**The moat,** if one develops, is operational reliability, integration quality, accumulated
workflow knowledge and trust. It is not address encoding.

## 6. Product principles

These guide every trade-off. In a conflict, the earlier principle wins.

1. **Correct before fast.** Never credit twice, never lose a deposit, never round silently.
2. **Evidence over assertion.** Every number links back to on-chain evidence or to an audited
   human action.
3. **Visible over clean.** Show exceptions. A tidy dashboard that hides a problem is a bug.
4. **Boring technology, explicit boundaries.** Prefer proven tools and clear module and process
   boundaries over clever abstractions.
5. **Developer experience is the product.** If it cannot be integrated in an afternoon, it does
   not exist.
6. **Honest claims only.** No audit, compliance, uptime or custody claims that have not been
   independently established.
7. **Open by default.** Code, decisions (ADRs) and roadmap are public, except security-sensitive
   details.

## 7. What Centrava is not (non-goals)

Not a consumer wallet. Not an exchange. Not a token project. Not a custodian. Not a generic
smart-contract platform. Not a full accounting or ERP system. Not a promise that every deposit
can be automatically recovered. Not an automatic withdrawal service.

## 8. Success measures

**Validation (before scaling beyond MVP)**, from spec §3.5:
- ~10 discovery interviews; ≥5 people who have the attribution or reconciliation pain;
  ≥3 credible pilot interests; 1–2 concrete integration commitments.

**Product health (after MVP):**

| Metric | Target to aim for |
|---|---|
| Time from signup to first attributed testnet deposit | < 15 minutes |
| Duplicate credits | 0, by construction and by test |
| Missed deposits detected by reconciliation | 0 tolerated without an alert |
| Ingest lag (ledger close → deposit recorded), p95 | < 10 s |
| Webhook first-attempt delivery latency, p95 | < 5 s after posting |
| Unmatched-deposit resolution time (ops) | measured, then reduced |

## 9. Long-term direction (not commitments)

1. Stellar Mainnet for pilots, still non-custodial, after the readiness gate.
2. Payout recording, then optional unsigned-transaction building for business-signed withdrawals.
3. Ledger exports (CSV, accounting integrations), scheduled reconciliation, alerting.
4. More routing strategies. Other chains only when customers ask, through the same
   `ChainSource` and decoder abstractions.
5. CAP-87 (ML-DSA) authorization for vault policies, only with a real threat model and customer
   demand.
