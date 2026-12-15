# ADR-0003: Non-custodial by default

- **Status:** Accepted (founder confirmed 2026-12-16)
- **Date:** 2026-12-15

## Context
The spec mentions a "controlled operator", vault withdrawals and `/v1/withdrawals`, without
deciding who holds the keys. If Centrava holds keys that move customer funds, it becomes a
custodian: licensing (money transmission / VASP), insurance, audits and liability follow, and
Centrava's servers become a high-value theft target. The product's value (attribution, ledger,
reconciliation) does not require holding keys.

## Decision
Centrava never holds keys that can move funds. Businesses own their destinations (a vault
deployed from our open-source template with *their* admin key, or their own `G…` account).
Centrava watches, allocates routing IDs, attributes, records, notifies and reconciles.
Withdrawals are executed by the business; Centrava records and reconciles them (payout recording
in Beta). `/v1/withdrawals` is removed from the API.

## Consequences
- Much smaller security and regulatory surface. A clear "infrastructure, not custodian" story.
- Onboarding includes a vault-deploy step for the business (mitigated by pre-filled commands, and
  later a wallet-based deploy).
- Outflows must be indexed so reconciliation works (ADR-0007).
- A future "Centrava builds an unsigned transaction, the business signs it" feature stays
  compatible.

## Alternatives considered
- Centrava-operated custodial vault: simpler onboarding, but regulatory and security burden
  unsuitable for an early open-source project.
