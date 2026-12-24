# Ledger and Reconciliation

> **Status:** Proposed · **Related:** ADR-0007 (double-entry), ADR-0012 (amounts)
> **Implements:** FR-LED-*, FR-REC-*
> New to double-entry? Read [`../learning/concepts-explained.md#double-entry-bookkeeping`](../learning/concepts-explained.md#double-entry-bookkeeping) first.

## 1. Principles (non-negotiable)

1. **Double-entry.** Every journal entry has ≥2 postings, and they sum to **zero per asset**.
2. **Immutable.** Journal entries and postings are never updated or deleted. Corrections are new
   entries (reversal or adjustment) that reference the original.
3. **Integer units.** Amounts are raw token units (`NUMERIC(39,0)`, i.e. i128 range). Decimals
   are display metadata on the asset. No floating point, no rounding.
4. **One source event, one original entry.** `UNIQUE (source_type, source_id)` for original
   entries.
5. **Balances are derived.** Any stored balance is a cache that MUST be reproducible from
   postings.
6. **Single-asset entries.** No FX inside the ledger. An entry can contain postings in several
   assets only if each asset balances on its own (not needed in MVP).

## 2. Sign convention

A posting has a signed `amount`: **positive = debit, negative = credit**.
`Σ amount = 0` for every `(journal_entry, asset)`.

| Account type | Normal balance | Meaning | Increases with |
|---|---|---|---|
| `vault_holdings` | debit (asset) | tokens the destination holds on-chain, per our ledger | debit (+) |
| `customer_liability` | credit (liability) | what the business owes a customer | credit (−) |
| `suspense` | credit (liability) | unmatched inbound funds held pending investigation | credit (−) |
| `unclassified_outflow` | debit (clearing) | outbound funds not yet explained by the business | debit (+) |
| `adjustments` (Beta) | either | audited manual corrections, with approval | — |

Accounts are scoped to `(org_id, environment, asset_id)` plus `destination_id` (holdings,
suspense, unclassified outflow) or `customer_id` (customer liability). Accounts are created
lazily, at first posting, with a unique key on that scope.

## 3. Journal entry catalogue

| Entry type | Trigger | Postings (asset A, amount N) |
|---|---|---|
| `deposit_credit` | attributed inbound transfer | `+N vault_holdings(D)` · `−N customer_liability(C)` |
| `deposit_suspense` | unmatched inbound transfer | `+N vault_holdings(D)` · `−N suspense(D)` |
| `outflow_detected` | outbound transfer from D | `+N unclassified_outflow(D)` · `−N vault_holdings(D)` |
| `internal_transfer` | transfer between two watched destinations of the same org | `+N vault_holdings(D2)` · `−N vault_holdings(D1)` |
| `manual_attribution` (Beta) | operator attributes an unmatched deposit | `+N suspense(D)` · `−N customer_liability(C)` |
| `outflow_classification` (Beta) | business declares outflow as customer withdrawal | `+N customer_liability(C)` · `−N unclassified_outflow(D)` |
| `outflow_classification_treasury` (Beta) | treasury sweep | `+N treasury_out(org)` · `−N unclassified_outflow(D)` |
| `reversal` | correcting a wrong *manual* entry | exact negation of the original postings, `reverses_entry_id` set |

Chain-derived entries (`deposit_*`, `outflow_detected`) are **never reversed by humans**, because
the chain events really happened. Mistakes in attribution are corrected with a new attribution
entry, for example `customer_liability(C_wrong)` → `customer_liability(C_right)`, with reason and
approval.

### Worked example

```
1. Deposit 100 USDC to W(alice)          +100 vault  −100 alice
2. Deposit  50 USDC, unknown routing id   +50 vault   −50 suspense
3. Business withdraws 30 from the vault   +30 unclassified  −30 vault
4. (Beta) Ops attributes #2 to bob        +50 suspense  −50 bob
5. (Beta) Outflow #3 = alice withdrawal   +30 alice   −30 unclassified

Balances: vault +120 | alice −70 | bob −50 | suspense 0 | unclassified 0  → Σ = 0 ✓
On-chain vault balance: 100 + 50 − 30 = 120 ✓
```

## 4. Database enforcement

Written in migration `0007_ledger-rules.sql`; in short:

```sql
-- Balanced and complete entries, checked at COMMIT
CREATE CONSTRAINT TRIGGER postings_balanced AFTER INSERT ON ledger_postings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION assert_entry_balanced();
CREATE CONSTRAINT TRIGGER entry_balanced AFTER INSERT ON journal_entries      -- refuses empty entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION assert_entry_balanced();

-- Immutability for everyone, including the owner: accounts, entries and postings
CREATE TRIGGER ledger_postings_immutable BEFORE UPDATE OR DELETE ON ledger_postings
  FOR EACH ROW EXECUTE FUNCTION raise_immutable();                            -- and BEFORE TRUNCATE
```

`assert_entry_balanced` checks two things: `SUM(amount) = 0` per asset, and that the number of
postings equals the entry's `posting_count`. The second check closes a hole: without it, someone
could add a second *balanced* pair of postings to an old entry and change history with no UPDATE.

Services have no `UPDATE`, `DELETE` or `TRUNCATE` privilege on these tables; the triggers are a
second lock that also stops migrations and manual SQL.

**Not enforced by the database** (the ledger code must, before Beta adds manual entries): that a
`reversal` is the exact negation of its original, and that chain-derived entries are not reversed.

The application `ledger` package *also* validates balance before insert, so it gives good error
messages. The database is the final guard.

## 5. Balance queries

Persistence lives in `packages/db` (`postJournalEntry`, `balanceOf`): see its
[README](../../packages/db/README.md#ledger).

- `balance(account, asOfLedger?) = SUM(amount) WHERE account_id = ? [AND ledger_seq <= ?]`
  (for credit-normal accounts, display `−SUM`).
- Index: `(account_id, ledger_seq)`, which is sufficient for MVP volumes.
- **Later**, when measured as necessary: an `account_balance_snapshots` table written by a
  background job (balance at ledger L) + a SUM over the tail since L. We avoid updating a
  running-balance row inside TX2, because the shared `vault_holdings` row would become a lock
  hot-spot.
- The API (P5-T10) reads balances the same way, at request time: `GET /v1/balances` per destination
  and asset (holdings, suspense, unclassified outflow) and `GET /v1/customers/{id}/balances`, both
  with an optional `as_of_ledger`; credit-normal accounts are shown as positive amounts owed.
  `GET /v1/ledger/entries` lists entries with their postings (`packages/db/src/ledger-reads.ts`).
- Every posting carries `ledger_seq`. For chain-derived entries this is the event's ledger. For
  manual entries it is the latest processed ledger at the time of posting. This makes
  "as of ledger L" well-defined for reconciliation.

## 6. Reconciliation

### 6.1 What it proves

At a snapshot ledger `L`, R1 is checked for each `(destination D, asset A)` in the run's scope,
and R2 for each asset `A` over **all** of the tenant's accounts in that asset:

| Check | Equation | Catches |
|---|---|---|
| **R1 Chain ↔ ledger** | `onchain_balance(D, A, L) == balance(vault_holdings(D, A), ≤ L)` | missed or duplicated events, decoder bugs, fake-event leakage, indexer gaps |
| **R2 Accounting identity** | `Σ_D vault_holdings == −(Σ_C customer_liability + Σ_D suspense) − Σ_D unclassified_outflow − treasury_out` (at ≤ L), i.e. all account balances of asset A sum to zero | ledger corruption, posting bugs, tampering |
| **R3 Sanity** | no customer liability with a debit balance (customer "owes" funds); suspense and unclassified outflow age below threshold | over-attribution, forgotten investigations |

R2 holds automatically if every entry balances. It is still checked, because it proves the
database constraints actually worked. Cheap insurance.

R2 is per asset, not per destination. A customer's liability account is shared by all
destinations (a customer can have addresses at several vaults), so with two vaults no single
vault's holdings equal "all customer liabilities". An earlier version of this document wrote R2
per destination; that only works for an organization with one destination per asset (corrected
in P2-T07).

### 6.2 Algorithm (snapshot consistency)

Built in P8-T02: `apps/worker/src/reconciliation` runs the steps, `packages/db/src/reconciliation.ts`
does the database work and `reconcile()` in `packages/ledger` decides.

```
1. for each (D, A) in scope: read B via SAC.balance(D) simulation → B is true for exactly ledger L(D,A)
      any balance unreadable → run 'failed' (balance_unreadable); never a balance of 0
2. wait until, for every D, the indexer has stored everything up to L (its watch is caught up and its
   stream's cursor_ledger ≥ L) and no event of the network up to the highest L is still pending
      not within 2 minutes → 'incomplete' (indexer_behind); halted before L → at once (indexer_halted)
3. in ONE database transaction (REPEATABLE READ: every number comes from the same moment):
   a. check step 2 again, inside the transaction
   b. ledger side: Lv = balance(vault_holdings(D,A), ≤ L(D,A)); account totals per asset for R2, R3
   c. diff ≠ 0, or R2 fails → exception(reconciliation_discrepancy, critical)
   d. store reconciliation_items {D, A, L, onchain=B, ledger=Lv, diff=B−Lv, exception} and, per
      asset, reconciliation_asset_checks (the totals and the R3 flags)
   e. mark deposits and outflows (set-based), finish the run, store the reconciliation.completed event
```

Tolerance is **zero**: integer units must match exactly.

- **Each balance has its own ledger.** Several balances cannot be read at one ledger, so each item is
  compared at the ledger of its own reading. The run's `snapshot_ledger` is the highest of them, and
  R2 is checked there.
- **What is compared:** the assets a destination accepts, and assets it no longer accepts but has ledger
  accounts for (the tokens may still be there). Nothing in scope → `failed` (`nothing_to_reconcile`).
- **Marks.** A matched item marks every deposit and outflow of that destination and asset with
  `ledger_seq ≤ L` as `reconciled`. A discrepancy marks only those still `unreconciled`: what an
  earlier run matched stays reconciled, so the `discrepancy` records are the ones to look at first. A
  later match turns them into `reconciled`. When R2 fails for an asset, nothing of it is marked
  `reconciled`.
- **Exceptions.** One open exception per destination and asset, and one per asset for R2: a repeated
  run updates its numbers instead of opening another. It is not resolved automatically when a later
  run matches; a person closes it with a note. The database refuses a result that differs without its
  exception.

### 6.3 Runs

- `reconciliation_runs`: id, org, environment, scope (destinations, assets), requested_by
  (user or `system`), snapshot_ledger, status (`running`, `matched`, `discrepancy`,
  `incomplete`, `failed`), status_reason, started/finished timestamps.
- A run without a result says why in `status_reason`: `indexer_behind`, `indexer_halted`
  (incomplete); `balance_unreadable`, `nothing_to_reconcile`, `internal_error` (failed). It compared
  nothing, and must never be shown as "matched" or as a discrepancy.
- **The run row is the job.** A worker claims a `running` run with `SKIP LOCKED` and a 60-second lease
  that it keeps renewing. If the worker dies, another takes over when the lease expires. `attempts`
  counts the claims and is the fence: only the latest claim can change the run. After five attempts
  the run ends as `failed` (`internal_error`).
- Started with `POST /v1/reconciliation-runs` (P8-T03) by a person or an API key; at most five per
  organization and environment can be in progress, so one business cannot fill the queue. The API's
  database role can insert only the columns of a request, never a status or a result.
- Manual trigger in MVP (FR-REC-1). Scheduled hourly in Beta (FR-REC-5).
- Runs and items are immutable once finished. Investigation happens on the linked exception.

### 6.4 Known limitations to communicate in the UI

- **Tokens a vault held before it was registered** are not in the ledger, because Centrava records from
  `watch_from_ledger` on and has no opening-balance entry. Such a vault shows a constant difference
  (chain > ledger). Register a new, empty vault, as the guides do; the exception's details name the
  ledger that recording started at (`recordedFromLedger`). An audited opening-balance entry is an open
  decision.
- XLM held by a **G-account** destination is also reduced by transaction fees (CAP-67 `fee`
  events). For M/memo strategies (Beta), fee events from the destination account MUST be indexed
  and posted (`fees_paid`), or R1 fails for native XLM. Vault contracts do not pay fees, so the
  MVP is unaffected.
- Assets with issuer clawback can lose balance without the business acting. `clawback` events
  are indexed and raise high-severity exceptions.

## 7. The `packages/ledger` module

Pure TypeScript, no I/O ([README](../../packages/ledger/README.md)):

```ts
type AccountKey = { type: "vault_holdings" | "suspense" | "unclassified_outflow"; destinationId }
                | { type: "customer_liability"; customerId } | { type: "treasury_out" };
type Posting = { account: AccountKey; assetId: Uuid; amount: RawAmount };
type JournalEntryDraft = { type; source: { type; id }; ledgerSeq; actor; reason?; approvedBy?;
                           reversesEntryId?; postings: Posting[] };

buildDepositCredit(facts) / buildDepositSuspense / buildOutflow / buildInternalTransfer
buildManualAttribution / buildOutflowClassification / buildTreasuryClassification   // Beta
buildReversal(original, facts)          // exact negation; never for chain-derived entries
assertBalanced(draft)                   // throws DomainError("invariant_violation", details.rule)
assertReverses(reversal, original)
balancesOf(lines, asOfLedger?) / balanceOf / totalsByType
reconcile(input): ReconcileResult       // R1 per destination, R2 per asset, R3 flags
```

Builders call `assertBalanced` before returning. The DB layer (`packages/db`) persists drafts and
calls `assertReverses` before storing a reversal. Property-based tests (fast-check) generate
random chain event sequences against an independent model of the chain and check that every
entry balances, that accounts sum to zero per asset, that reconciliation matches the chain, and
that a missed or duplicated event is always caught by R1. See testing-strategy.
