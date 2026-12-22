// Ledger accounts (ledger-and-reconciliation.md §2). An account is identified by its key plus the
// asset of the postings: the database creates the row lazily, at the first posting, with a unique
// constraint on that scope. These names must match the `ledger_account_type` enum in packages/db.
import type { Uuid } from "@centrava/core";

export const ACCOUNT_TYPES = [
  "vault_holdings",
  "customer_liability",
  "suspense",
  "unclassified_outflow",
  "treasury_out",
  "adjustments",
] as const;

export type AccountType = (typeof ACCOUNT_TYPES)[number];

export type NormalBalance = "debit" | "credit";

/**
 * The side on which each account type grows. `adjustments` (Beta) can be either and is not yet
 * used by any entry, so it has no key below.
 */
export const NORMAL_BALANCE = {
  vault_holdings: "debit",
  customer_liability: "credit",
  suspense: "credit",
  unclassified_outflow: "debit",
  treasury_out: "debit",
} as const satisfies Record<Exclude<AccountType, "adjustments">, NormalBalance>;

/** Which account a posting goes to, without its asset (the posting carries the asset). */
export type AccountKey =
  | { readonly type: "vault_holdings" | "suspense" | "unclassified_outflow"; readonly destinationId: Uuid }
  | { readonly type: "customer_liability"; readonly customerId: Uuid }
  | { readonly type: "treasury_out" };

export const vaultHoldings = (destinationId: Uuid): AccountKey => ({ type: "vault_holdings", destinationId });
export const customerLiability = (customerId: Uuid): AccountKey => ({ type: "customer_liability", customerId });
export const suspense = (destinationId: Uuid): AccountKey => ({ type: "suspense", destinationId });
export const unclassifiedOutflow = (destinationId: Uuid): AccountKey => ({
  type: "unclassified_outflow",
  destinationId,
});
export const treasuryOut = (): AccountKey => ({ type: "treasury_out" });

/** A stable text form of an account key, e.g. `vault_holdings:<destination id>`. */
export function accountKeyString(key: AccountKey): string {
  switch (key.type) {
    case "customer_liability":
      return `${key.type}:${key.customerId}`;
    case "treasury_out":
      return key.type;
    default:
      return `${key.type}:${key.destinationId}`;
  }
}

/** The full scope of one account row: key plus asset. */
export function accountScopeString(key: AccountKey, assetId: Uuid): string {
  return `${accountKeyString(key)}@${assetId}`;
}

/**
 * A balance as people read it: positive when the account holds its normal kind of value. Postings
 * are stored signed (debit +, credit −), so credit-normal accounts are negated for display.
 */
export function displayBalance(type: keyof typeof NORMAL_BALANCE, signedSum: bigint): bigint {
  return NORMAL_BALANCE[type] === "credit" ? -signedSum : signedSum;
}
