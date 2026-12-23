// Turns ledger records into API objects (P5-T10). Amounts leave as decimal strings of raw units,
// with an exact formatted copy (ADR-0012): never a JSON number, never rounded.
import { formatAmount, type RawAmount, toPublicId, type Uuid } from "@centrava/core";
import type { JournalEntryRecord, MovementAsset } from "@centrava/db";
import type { getJournalEntry, RouteOutput } from "@centrava/schemas";

export type JournalEntryResponse = RouteOutput<typeof getJournalEntry>;

export function toAssetRef(asset: MovementAsset) {
  return {
    id: toPublicId("ast", asset.id as Uuid),
    symbol: asset.displaySymbol,
    contract_id: asset.contractId,
    decimals: asset.decimals,
  };
}

/** `amount` and `amount_formatted` for raw units of `asset`; negative amounts keep their sign. */
export function money(amount: bigint, asset: MovementAsset) {
  return { amount: amount.toString(), amount_formatted: formatAmount(amount as RawAmount, asset.decimals) };
}

const SOURCE_PREFIXES = { deposit: "dep", outflow: "out" } as const;

function sourceOf(entry: JournalEntryRecord): JournalEntryResponse["source"] {
  if (entry.sourceType !== "deposit" && entry.sourceType !== "outflow") {
    // Only chain-derived entries exist before Beta. A new source type must be added to the
    // contract first; failing loudly beats showing a raw internal ID.
    throw new Error(`journal entry ${entry.id} has a source type the API does not know: ${entry.sourceType}`);
  }
  return { type: entry.sourceType, id: toPublicId(SOURCE_PREFIXES[entry.sourceType], entry.sourceId as Uuid) };
}

function actorId(entry: JournalEntryRecord): string | null {
  if (entry.actorId === null) return null;
  return toPublicId(entry.actorType === "api_key" ? "key" : "usr", entry.actorId as Uuid);
}

export function toJournalEntryResponse(entry: JournalEntryRecord): JournalEntryResponse {
  return {
    id: toPublicId("je", entry.id as Uuid),
    object: "journal_entry",
    environment: entry.environment,
    type: entry.type,
    source: sourceOf(entry),
    ledger: entry.ledgerSeq,
    actor: { type: entry.actorType, id: actorId(entry) },
    reason: entry.reason,
    reverses: entry.reversesEntryId === null ? null : toPublicId("je", entry.reversesEntryId as Uuid),
    postings: entry.postings.map((posting) => ({
      account: {
        id: toPublicId("acct", posting.accountId as Uuid),
        type: posting.accountType,
        destination: posting.destinationId === null ? null : toPublicId("dst", posting.destinationId as Uuid),
        customer: posting.customerId === null ? null : toPublicId("cus", posting.customerId as Uuid),
      },
      asset: toAssetRef(posting.asset),
      ...money(posting.amount, posting.asset),
    })),
    created_at: entry.createdAt.toISOString(),
  };
}
