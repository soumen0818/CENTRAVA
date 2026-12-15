# ADR-0007: Strict double-entry ledger in PostgreSQL

- **Status:** Proposed
- **Date:** 2026-12-15

## Context
The spec requires an append-only ledger with clear debit/credit semantics and reconciliation of
liabilities against on-chain assets. Unmatched deposits and outflows must be accounted for, or
reconciliation cannot balance.

## Decision
Journal entries with signed postings (+ debit / − credit) that must sum to zero per asset
(deferred constraint trigger). Entries and postings are immutable (triggers + revoked grants).
Account types: `vault_holdings`, `customer_liability`, `suspense`, `unclassified_outflow` (+
`treasury_out`, `adjustments` later). Unmatched deposits post to suspense; outflows post to
unclassified outflow. Balances are derived from postings.

## Consequences
- Reconciliation becomes exact equations (R1 chain ↔ holdings, R2 identity).
- Every correction is visible history.
- Developers must learn basic double-entry (see learning doc).

## Alternatives considered
- Single-entry balance table with history: simpler, but cannot prove completeness or catch
  posting bugs.
- External ledger engine (TigerBeetle, Formance, Blnk): powerful, but adds an operational
  dependency. Revisit at high scale.
