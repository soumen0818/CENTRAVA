// Reconciliation as a pure function (ledger-and-reconciliation.md §6). The worker gathers the
// numbers (chain balances, ledger sums at the snapshot ledger, counts and ages) and this decides.
//
// R1 compares each destination's on-chain balance with its vault_holdings account.
// R2 checks the accounting identity for the whole asset of the tenant: all account balances sum
// to zero. It is per asset, not per destination, because a customer's liability account is shared
// by all destinations: with two vaults, no single vault equals "all liabilities".
// R3 sanity checks raise flags but do not change the status.
import { DomainError, type Uuid } from "@centrava/core";
import type { AccountTotals } from "./balances.js";

export interface DestinationBalances {
  readonly destinationId: Uuid;
  /** Balance read from the chain at the snapshot ledger (raw units, never negative). */
  readonly onchainBalance: bigint;
  /** Signed sum of the destination's vault_holdings postings up to the snapshot ledger. */
  readonly vaultBalance: bigint;
  /** Signed sums up to the snapshot ledger (credit-normal suspense is ≤ 0 when healthy). */
  readonly suspenseBalance: bigint;
  readonly unclassifiedOutflowBalance: bigint;
}

export interface SanityInputs {
  readonly now: Date;
  /** Customers of this asset whose liability balance is a debit (> 0): they "owe" funds. */
  readonly customersWithDebitBalance: number;
  /** When the oldest deposit still in suspense arrived, if any. */
  readonly oldestSuspenseAt: Date | null;
  /** When the oldest outflow not yet classified happened, if any. */
  readonly oldestUnclassifiedOutflowAt: Date | null;
  readonly maxSuspenseAgeMs: number;
  readonly maxUnclassifiedOutflowAgeMs: number;
}

export interface ReconcileInput {
  readonly assetId: Uuid;
  readonly snapshotLedger: number;
  /** The destinations in the run's scope (R1). */
  readonly destinations: readonly DestinationBalances[];
  /** Signed totals of every account of this asset in the tenant, up to the snapshot ledger (R2). */
  readonly totals: AccountTotals;
  readonly sanity: SanityInputs;
}

export const DESTINATION_FLAGS = ["suspense_debit_balance", "unclassified_outflow_credit_balance"] as const;
export const ASSET_FLAGS = ["customer_debit_balance", "suspense_aged", "unclassified_outflow_aged"] as const;
export type DestinationFlag = (typeof DESTINATION_FLAGS)[number];
export type AssetFlag = (typeof ASSET_FLAGS)[number];

export type ReconcileStatus = "matched" | "discrepancy";

export interface DestinationResult {
  readonly destinationId: Uuid;
  readonly onchainBalance: bigint;
  readonly vaultBalance: bigint;
  /** onchain − ledger: negative when the ledger records more than the chain holds. */
  readonly diff: bigint;
  /** R1: matched exactly when diff is 0 (tolerance is zero). */
  readonly status: ReconcileStatus;
  readonly flags: readonly DestinationFlag[];
}

export interface ReconcileResult {
  readonly assetId: Uuid;
  readonly snapshotLedger: number;
  readonly destinations: readonly DestinationResult[];
  /** R2: the sum of all account totals; 0 when the identity holds. */
  readonly identityImbalance: bigint;
  readonly identityOk: boolean;
  readonly flags: readonly AssetFlag[];
  /** Matched only when every destination matches and the identity holds. Flags do not count. */
  readonly status: ReconcileStatus;
}

function invalid(message: string): never {
  throw new DomainError("invariant_violation", `reconciliation input: ${message}`, {
    details: { rule: "reconcile_input" },
  });
}

function checkInput(input: ReconcileInput): void {
  if (!Number.isInteger(input.snapshotLedger) || input.snapshotLedger < 1) invalid("snapshot ledger must be ≥ 1");
  if (input.destinations.length === 0) invalid("no destinations");
  const seen = new Set<string>();
  for (const destination of input.destinations) {
    if (seen.has(destination.destinationId)) invalid(`destination ${destination.destinationId} appears twice`);
    seen.add(destination.destinationId);
    if (destination.onchainBalance < 0n) invalid("an on-chain balance is negative");
  }
  const { sanity } = input;
  if (!Number.isInteger(sanity.customersWithDebitBalance) || sanity.customersWithDebitBalance < 0) {
    invalid("customersWithDebitBalance must be a count");
  }
  if (!(sanity.maxSuspenseAgeMs > 0 && sanity.maxUnclassifiedOutflowAgeMs > 0)) invalid("age limits must be positive");
}

const olderThan = (since: Date | null, now: Date, limitMs: number): boolean =>
  since !== null && now.getTime() - since.getTime() > limitMs;

export function reconcile(input: ReconcileInput): ReconcileResult {
  checkInput(input);
  const destinations = input.destinations.map((d): DestinationResult => {
    const diff = d.onchainBalance - d.vaultBalance;
    const flags: DestinationFlag[] = [];
    if (d.suspenseBalance > 0n) flags.push("suspense_debit_balance");
    if (d.unclassifiedOutflowBalance < 0n) flags.push("unclassified_outflow_credit_balance");
    return {
      destinationId: d.destinationId,
      onchainBalance: d.onchainBalance,
      vaultBalance: d.vaultBalance,
      diff,
      status: diff === 0n ? "matched" : "discrepancy",
      flags,
    };
  });

  const identityImbalance = Object.values(input.totals).reduce((sum, total) => sum + total, 0n);
  const identityOk = identityImbalance === 0n;

  const { sanity } = input;
  const flags: AssetFlag[] = [];
  if (sanity.customersWithDebitBalance > 0) flags.push("customer_debit_balance");
  if (olderThan(sanity.oldestSuspenseAt, sanity.now, sanity.maxSuspenseAgeMs)) flags.push("suspense_aged");
  if (olderThan(sanity.oldestUnclassifiedOutflowAt, sanity.now, sanity.maxUnclassifiedOutflowAgeMs)) {
    flags.push("unclassified_outflow_aged");
  }

  const allMatched = destinations.every((d) => d.status === "matched");
  return {
    assetId: input.assetId,
    snapshotLedger: input.snapshotLedger,
    destinations,
    identityImbalance,
    identityOk,
    flags,
    status: allMatched && identityOk ? "matched" : "discrepancy",
  };
}
