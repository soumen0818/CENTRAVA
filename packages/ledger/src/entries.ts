// Journal entry builders (ledger-and-reconciliation.md §3). Every builder returns a draft that has
// already passed `assertBalanced`, so an unbalanced draft can only come from hand-written code, and
// the database refuses it again at commit.
import { DomainError, type RawAmount, type Uuid } from "@centrava/core";
import {
  type AccountKey,
  accountScopeString,
  customerLiability,
  suspense,
  treasuryOut,
  unclassifiedOutflow,
  vaultHoldings,
} from "./accounts.js";
import {
  type Actor,
  type EntryType,
  type JournalEntry,
  type JournalEntryDraft,
  REVERSIBLE_ENTRY_TYPES,
  SYSTEM,
} from "./entry-types.js";
import { assertBalanced } from "./invariants.js";

interface Movement {
  readonly assetId: Uuid;
  /** Raw token units; must be positive. */
  readonly amount: RawAmount;
  readonly ledgerSeq: number;
}

export interface DepositFacts extends Movement {
  readonly depositId: Uuid;
  readonly destinationId: Uuid;
}

export interface OutflowFacts extends Movement {
  readonly outflowId: Uuid;
  readonly destinationId: Uuid;
}

/** What a person adds to a manual entry. */
export interface ManualFacts {
  readonly actor: Actor;
  readonly reason?: string;
  readonly approvedBy?: Uuid;
  /** The latest processed ledger when the entry is made. */
  readonly ledgerSeq: number;
}

function positive(amount: RawAmount, entryType: EntryType): void {
  if (amount <= 0n) {
    throw new DomainError("invariant_violation", `${entryType} needs a positive amount`, {
      details: { rule: "positive_amount", entryType },
    });
  }
}

/** Debit `to`, credit `from`, by `amount`, then check the result. */
function twoLegs(
  base: Omit<JournalEntryDraft, "postings">,
  assetId: Uuid,
  amount: RawAmount,
  debit: AccountKey,
  credit: AccountKey,
): JournalEntryDraft {
  positive(amount, base.type);
  const draft: JournalEntryDraft = {
    ...base,
    postings: [
      { account: debit, assetId, amount },
      { account: credit, assetId, amount: -amount as RawAmount },
    ],
  };
  assertBalanced(draft);
  return draft;
}

/** An inbound transfer attributed to a customer: `+N vault_holdings(D)`, `−N customer_liability(C)`. */
export function buildDepositCredit(facts: DepositFacts & { readonly customerId: Uuid }): JournalEntryDraft {
  return twoLegs(
    {
      type: "deposit_credit",
      source: { type: "deposit", id: facts.depositId },
      ledgerSeq: facts.ledgerSeq,
      actor: SYSTEM,
    },
    facts.assetId,
    facts.amount,
    vaultHoldings(facts.destinationId),
    customerLiability(facts.customerId),
  );
}

/** An inbound transfer nobody can be credited for yet: `+N vault_holdings(D)`, `−N suspense(D)`. */
export function buildDepositSuspense(facts: DepositFacts): JournalEntryDraft {
  return twoLegs(
    {
      type: "deposit_suspense",
      source: { type: "deposit", id: facts.depositId },
      ledgerSeq: facts.ledgerSeq,
      actor: SYSTEM,
    },
    facts.assetId,
    facts.amount,
    vaultHoldings(facts.destinationId),
    suspense(facts.destinationId),
  );
}

/** Funds that left a destination: `+N unclassified_outflow(D)`, `−N vault_holdings(D)`. */
export function buildOutflow(facts: OutflowFacts): JournalEntryDraft {
  return twoLegs(
    {
      type: "outflow_detected",
      source: { type: "outflow", id: facts.outflowId },
      ledgerSeq: facts.ledgerSeq,
      actor: SYSTEM,
    },
    facts.assetId,
    facts.amount,
    unclassifiedOutflow(facts.destinationId),
    vaultHoldings(facts.destinationId),
  );
}

/**
 * A transfer between two watched destinations of the same organization:
 * `+N vault_holdings(D2)`, `−N vault_holdings(D1)`. Its source is the outflow from D1, so one
 * outflow gets either this entry or `outflow_detected`, never both (one source, one entry).
 */
export function buildInternalTransfer(facts: OutflowFacts & { readonly toDestinationId: Uuid }): JournalEntryDraft {
  return twoLegs(
    {
      type: "internal_transfer",
      source: { type: "outflow", id: facts.outflowId },
      ledgerSeq: facts.ledgerSeq,
      actor: SYSTEM,
    },
    facts.assetId,
    facts.amount,
    vaultHoldings(facts.toDestinationId),
    vaultHoldings(facts.destinationId),
  );
}

/** (Beta) A person attributes an unmatched deposit: `+N suspense(D)`, `−N customer_liability(C)`. */
export function buildManualAttribution(
  facts: Omit<DepositFacts, "ledgerSeq"> & ManualFacts & { readonly customerId: Uuid },
): JournalEntryDraft {
  return twoLegs(
    {
      type: "manual_attribution",
      source: { type: "deposit", id: facts.depositId },
      ...manual(facts),
    },
    facts.assetId,
    facts.amount,
    suspense(facts.destinationId),
    customerLiability(facts.customerId),
  );
}

/** (Beta) An outflow was a customer's withdrawal: `+N customer_liability(C)`, `−N unclassified_outflow(D)`. */
export function buildOutflowClassification(
  facts: Omit<OutflowFacts, "ledgerSeq"> & ManualFacts & { readonly customerId: Uuid },
): JournalEntryDraft {
  return twoLegs(
    { type: "outflow_classification", source: { type: "outflow", id: facts.outflowId }, ...manual(facts) },
    facts.assetId,
    facts.amount,
    customerLiability(facts.customerId),
    unclassifiedOutflow(facts.destinationId),
  );
}

/** (Beta) An outflow was a treasury sweep: `+N treasury_out`, `−N unclassified_outflow(D)`. */
export function buildTreasuryClassification(facts: Omit<OutflowFacts, "ledgerSeq"> & ManualFacts): JournalEntryDraft {
  return twoLegs(
    { type: "outflow_classification_treasury", source: { type: "outflow", id: facts.outflowId }, ...manual(facts) },
    facts.assetId,
    facts.amount,
    treasuryOut(),
    unclassifiedOutflow(facts.destinationId),
  );
}

function manual(facts: ManualFacts): Pick<JournalEntryDraft, "actor" | "ledgerSeq" | "reason" | "approvedBy"> {
  return {
    actor: facts.actor,
    ledgerSeq: facts.ledgerSeq,
    ...(facts.reason === undefined ? {} : { reason: facts.reason }),
    ...(facts.approvedBy === undefined ? {} : { approvedBy: facts.approvedBy }),
  };
}

/**
 * Undoes a wrong entry made by a person: the exact negation of its postings, in the same order.
 * Chain-derived entries are never reversed (the chain events really happened), and neither is a
 * reversal: make a new manual entry instead.
 */
export function buildReversal(
  original: JournalEntry,
  facts: ManualFacts & { readonly reason: string },
): JournalEntryDraft {
  if (!(REVERSIBLE_ENTRY_TYPES as readonly EntryType[]).includes(original.type)) {
    throw new DomainError("invariant_violation", `a ${original.type} entry cannot be reversed`, {
      details: { rule: "reversible", entryType: original.type },
    });
  }
  const draft: JournalEntryDraft = {
    type: "reversal",
    source: { type: "journal_entry", id: original.id },
    reversesEntryId: original.id,
    ...manual(facts),
    postings: original.postings.map((posting) => ({ ...posting, amount: -posting.amount as RawAmount })),
  };
  assertBalanced(draft);
  assertReverses(draft, original);
  return draft;
}

/** Checks that `reversal` is exactly the negation of `original` (the database cannot check this). */
export function assertReverses(reversal: JournalEntryDraft, original: JournalEntry): void {
  const fail = (why: string): never => {
    throw new DomainError("invariant_violation", `reversal does not undo entry ${original.id}: ${why}`, {
      details: { rule: "reversal_negates", entryType: "reversal" },
    });
  };
  if (reversal.type !== "reversal" || reversal.reversesEntryId !== original.id) fail("it names another entry");
  if (reversal.postings.length !== original.postings.length) fail("the number of postings differs");
  const expected = new Map<string, bigint>();
  for (const posting of original.postings) {
    expected.set(accountScopeString(posting.account, posting.assetId), -posting.amount);
  }
  for (const posting of reversal.postings) {
    if (expected.get(accountScopeString(posting.account, posting.assetId)) !== posting.amount) {
      fail("a posting is not the negation of the original");
    }
  }
}
