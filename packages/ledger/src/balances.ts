// Balance math (ledger-and-reconciliation.md §5). A balance is the signed sum of an account's
// postings, optionally only up to a chain ledger. The database computes the same sums in SQL; this
// is the reference implementation that tests and the reconciliation model use.
import type { Uuid } from "@centrava/core";
import { type AccountKey, type AccountType, accountScopeString } from "./accounts.js";
import type { JournalEntryDraft } from "./entry-types.js";

/** A posting together with the ledger of its entry. */
export interface PostedLine {
  readonly account: AccountKey;
  readonly assetId: Uuid;
  readonly amount: bigint;
  readonly ledgerSeq: number;
}

export function linesOf(entry: JournalEntryDraft): PostedLine[] {
  return entry.postings.map((posting) => ({ ...posting, ledgerSeq: entry.ledgerSeq }));
}

/**
 * Signed balance per account scope (`accountScopeString`), counting postings with
 * `ledgerSeq <= asOfLedger` when given. Sums are plain `bigint`: a running total is not limited
 * to the i128 range of a single amount.
 */
export function balancesOf(lines: Iterable<PostedLine>, asOfLedger?: number): Map<string, bigint> {
  const balances = new Map<string, bigint>();
  for (const line of lines) {
    if (asOfLedger !== undefined && line.ledgerSeq > asOfLedger) continue;
    const scope = accountScopeString(line.account, line.assetId);
    balances.set(scope, (balances.get(scope) ?? 0n) + line.amount);
  }
  return balances;
}

export function balanceOf(
  lines: Iterable<PostedLine>,
  account: AccountKey,
  assetId: Uuid,
  asOfLedger?: number,
): bigint {
  return balancesOf(lines, asOfLedger).get(accountScopeString(account, assetId)) ?? 0n;
}

/** Signed totals per account type for one asset: the ledger side of reconciliation check R2. */
export type AccountTotals = Readonly<Record<AccountType, bigint>>;

export const ZERO_TOTALS: AccountTotals = {
  vault_holdings: 0n,
  customer_liability: 0n,
  suspense: 0n,
  unclassified_outflow: 0n,
  treasury_out: 0n,
  adjustments: 0n,
};

export function totalsByType(lines: Iterable<PostedLine>, assetId: Uuid, asOfLedger?: number): AccountTotals {
  const totals: Record<AccountType, bigint> = { ...ZERO_TOTALS };
  for (const line of lines) {
    if (line.assetId !== assetId || (asOfLedger !== undefined && line.ledgerSeq > asOfLedger)) continue;
    totals[line.account.type] += line.amount;
  }
  return totals;
}
