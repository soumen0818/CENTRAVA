# @centrava/ledger

Pure double-entry domain and reconciliation math. No I/O.

| | |
|---|---|
| **Status** | Done: account keys, entry builders, invariants, balance math and reconciliation (P2-T07). Persistence lives in `@centrava/db` (P2-T08) ([plan](../../docs/plan/implementation-plan.md)). |
| **May import** | core ([module boundaries](../../docs/engineering/repository-structure.md#2-module-boundaries-enforced-by-dependency-cruiser-in-ci)) |
| **Visibility** | internal (`private: true`) |

## What it provides

Everything is a pure function: no database, network, clock or randomness. The spec is
[ledger-and-reconciliation.md](../../docs/architecture/ledger-and-reconciliation.md).

| Export | What it does |
|---|---|
| `vaultHoldings(d)`, `customerLiability(c)`, `suspense(d)`, `unclassifiedOutflow(d)`, `treasuryOut()` | account keys; the posting carries the asset |
| `buildDepositCredit`, `buildDepositSuspense`, `buildOutflow`, `buildInternalTransfer` | chain-derived entries (actor `system`) |
| `buildManualAttribution`, `buildOutflowClassification`, `buildTreasuryClassification` | (Beta) entries made by people, with actor, reason and approval |
| `buildReversal(original, facts)`, `assertReverses` | undo a manual entry exactly; chain-derived entries are never reversed |
| `assertBalanced(draft)` | every rule an entry must meet; throws `DomainError("invariant_violation")` with `details.rule` |
| `balancesOf`, `balanceOf`, `totalsByType`, `displayBalance` | balance math, optionally "as of ledger L" |
| `reconcile(input)` | R1 (chain = vault, per destination), R2 (accounts sum to zero, per asset), R3 flags |

Amounts are `RawAmount` (`bigint`) from `@centrava/core`. Positive is debit, negative is credit.

```ts
import { buildDepositCredit } from "@centrava/ledger";

const entry = buildDepositCredit({ depositId, destinationId, customerId, assetId, amount, ledgerSeq });
// entry.postings: +amount vault_holdings(destination), −amount customer_liability(customer)
```

## Tests

`ledger.property.test.ts` runs random sequences of deposits, outflows and internal transfers
against a separate model of the chain (fast-check). Every entry must balance, the accounts must
sum to zero per asset, reconciliation must match the chain, and a missed or duplicated event
must always be caught. `reconcile.test.ts` reproduces the worked example of the ledger doc.

## Scripts

| Command | What it does |
|---|---|
| `pnpm build` | compiles `src/` to `dist/` (ESM + type declarations) |
| `pnpm typecheck` | type-checks sources and tests |
| `pnpm test` | runs unit tests with Vitest |
