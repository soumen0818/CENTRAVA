// Journal entry types (ledger-and-reconciliation.md §3). A draft is what the database layer
// persists: one journal entry and its postings.
import type { RawAmount, Uuid } from "@centrava/core";
import type { AccountKey } from "./accounts.js";

/** Must match the `journal_entry_type` enum in packages/db. */
export const ENTRY_TYPES = [
  "deposit_credit",
  "deposit_suspense",
  "outflow_detected",
  "internal_transfer",
  "manual_attribution",
  "outflow_classification",
  "outflow_classification_treasury",
  "reversal",
] as const;

export type EntryType = (typeof ENTRY_TYPES)[number];

/** Entries that record something that happened on chain: written by the system, never reversed. */
export const CHAIN_DERIVED_ENTRY_TYPES = [
  "deposit_credit",
  "deposit_suspense",
  "outflow_detected",
  "internal_transfer",
] as const satisfies readonly EntryType[];

/** Entries made by people, which can be undone with a `reversal`. */
export const REVERSIBLE_ENTRY_TYPES = [
  "manual_attribution",
  "outflow_classification",
  "outflow_classification_treasury",
] as const satisfies readonly EntryType[];

export function isChainDerived(type: EntryType): boolean {
  return (CHAIN_DERIVED_ENTRY_TYPES as readonly EntryType[]).includes(type);
}

/** Who made an entry. Only the system has no ID. */
export type Actor = { readonly type: "system" } | { readonly type: "user" | "api_key"; readonly id: Uuid };

export const SYSTEM: Actor = { type: "system" };

/** One side of an entry: positive = debit, negative = credit. */
export interface Posting {
  readonly account: AccountKey;
  readonly assetId: Uuid;
  readonly amount: RawAmount;
}

export interface JournalEntryDraft {
  readonly type: EntryType;
  /** The business event behind the entry, e.g. `{ type: "deposit", id }`. */
  readonly source: { readonly type: string; readonly id: Uuid };
  /** The chain ledger of the event, or the latest processed ledger for entries made by people. */
  readonly ledgerSeq: number;
  readonly actor: Actor;
  readonly reason?: string;
  readonly approvedBy?: Uuid;
  readonly reversesEntryId?: Uuid;
  readonly postings: readonly Posting[];
}

/** A draft that the database has stored, with its ID. */
export interface JournalEntry extends JournalEntryDraft {
  readonly id: Uuid;
}
