// @centrava/ledger: the double-entry domain and reconciliation math. Pure functions, no I/O; the
// database layer (packages/db) persists what these functions build.
export {
  ACCOUNT_TYPES,
  type AccountKey,
  type AccountType,
  accountKeyString,
  accountScopeString,
  customerLiability,
  displayBalance,
  NORMAL_BALANCE,
  type NormalBalance,
  suspense,
  treasuryOut,
  unclassifiedOutflow,
  vaultHoldings,
} from "./accounts.js";
export {
  type AccountTotals,
  balanceOf,
  balancesOf,
  linesOf,
  type PostedLine,
  totalsByType,
  ZERO_TOTALS,
} from "./balances.js";
export {
  assertReverses,
  buildDepositCredit,
  buildDepositSuspense,
  buildInternalTransfer,
  buildManualAttribution,
  buildOutflow,
  buildOutflowClassification,
  buildReversal,
  buildTreasuryClassification,
  type DepositFacts,
  type ManualFacts,
  type OutflowFacts,
} from "./entries.js";
export {
  type Actor,
  CHAIN_DERIVED_ENTRY_TYPES,
  ENTRY_TYPES,
  type EntryType,
  isChainDerived,
  type JournalEntry,
  type JournalEntryDraft,
  type Posting,
  REVERSIBLE_ENTRY_TYPES,
  SYSTEM,
} from "./entry-types.js";
export { assertBalanced, type LedgerRule } from "./invariants.js";
export {
  ASSET_FLAGS,
  type AssetFlag,
  DESTINATION_FLAGS,
  type DestinationBalances,
  type DestinationFlag,
  type DestinationResult,
  type ReconcileInput,
  type ReconcileResult,
  type ReconcileStatus,
  reconcile,
  type SanityInputs,
} from "./reconcile.js";
