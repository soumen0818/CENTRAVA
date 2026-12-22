// The rules every journal entry must meet before it is written (ledger-and-reconciliation.md §1,
// §4). The database checks the same rules again; checking here first gives a clear error instead of
// a rolled-back transaction, and covers what the database cannot see.
import { DomainError, I128_MAX, I128_MIN } from "@centrava/core";
import { accountScopeString } from "./accounts.js";
import { isChainDerived, type JournalEntryDraft } from "./entry-types.js";

/** `journal_entries.ledger_seq` is an `int` (a Stellar ledger sequence is a uint32 below 2^31 for decades). */
const MAX_LEDGER_SEQ = 2_147_483_647;
/** `journal_entries.posting_count` is a `smallint`. */
const MAX_POSTINGS = 32_767;

/** Rule names, reported in `DomainError.details.rule` for logs and tests. */
export type LedgerRule =
  | "posting_count"
  | "zero_amount"
  | "amount_range"
  | "duplicate_account"
  | "unbalanced"
  | "ledger_seq"
  | "source"
  | "actor"
  | "reason"
  | "reversal";

function violation(rule: LedgerRule, draft: JournalEntryDraft, message: string): never {
  throw new DomainError("invariant_violation", `${draft.type} entry: ${message}`, {
    details: { rule, entryType: draft.type },
  });
}

const SOURCE_TYPE: Partial<Record<JournalEntryDraft["type"], string>> = {
  deposit_credit: "deposit",
  deposit_suspense: "deposit",
  outflow_detected: "outflow",
};

const hasText = (value: string | undefined): boolean => value !== undefined && /\S/.test(value);

/**
 * Throws `DomainError("invariant_violation")` unless the draft is a valid entry: at least two
 * non-zero postings in range, no account twice, a zero sum per asset, a valid ledger sequence, and
 * the actor, source, reason and reversal rules of its type.
 */
export function assertBalanced(draft: JournalEntryDraft): void {
  const { postings } = draft;
  if (postings.length < 2 || postings.length > MAX_POSTINGS) {
    violation("posting_count", draft, `needs 2 to ${MAX_POSTINGS} postings, has ${postings.length}`);
  }
  if (!Number.isInteger(draft.ledgerSeq) || draft.ledgerSeq < 1 || draft.ledgerSeq > MAX_LEDGER_SEQ) {
    violation("ledger_seq", draft, "ledger sequence must be an integer from 1 to 2^31−1");
  }

  const sums = new Map<string, bigint>();
  const accounts = new Set<string>();
  for (const posting of postings) {
    if (posting.amount === 0n) violation("zero_amount", draft, "a posting has amount 0");
    if (posting.amount < I128_MIN || posting.amount > I128_MAX) {
      violation("amount_range", draft, "a posting is outside the i128 range");
    }
    const scope = accountScopeString(posting.account, posting.assetId);
    if (accounts.has(scope)) violation("duplicate_account", draft, `account ${scope} appears twice`);
    accounts.add(scope);
    sums.set(posting.assetId, (sums.get(posting.assetId) ?? 0n) + posting.amount);
  }
  for (const [assetId, sum] of sums) {
    if (sum !== 0n) violation("unbalanced", draft, `postings in asset ${assetId} sum to ${sum}, not 0`);
  }

  const expectedSource = SOURCE_TYPE[draft.type];
  if (expectedSource === undefined ? !hasText(draft.source.type) : draft.source.type !== expectedSource) {
    violation("source", draft, `source type must be ${expectedSource ?? "set"}`);
  }
  if (isChainDerived(draft.type) && (draft.actor.type !== "system" || draft.approvedBy !== undefined)) {
    violation("actor", draft, "chain-derived entries are written by the system, without approval");
  }
  if ((draft.type === "manual_attribution" || draft.type === "reversal") && !hasText(draft.reason)) {
    violation("reason", draft, "needs a reason");
  }
  if ((draft.type === "reversal") !== (draft.reversesEntryId !== undefined)) {
    violation("reversal", draft, "only a reversal names the entry it reverses, and it must");
  }
}
