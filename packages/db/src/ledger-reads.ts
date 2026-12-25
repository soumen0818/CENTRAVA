// The ledger for the API (P5-T10, ledger-and-reconciliation.md §5), read inside `tenantTx` as
// centrava_app under row-level security. Journal entries are immutable, and balances are always
// summed from postings (FR-LED-7): no cached balance can drift from the entries.
//
// Signs: a posting's amount is positive for a debit and negative for a credit. Balances here are
// the raw sums; the API turns credit-normal accounts (customer liability, suspense) around so that
// money owed shows as a positive number.
import { and, asc, desc, eq, gte, inArray, lt, lte, type SQL, sql } from "drizzle-orm";
import type { MovementAsset } from "./movements.js";
import { assets, journalEntries, ledgerAccounts, ledgerPostings } from "./schema/index.js";
import type { Environment, Tx } from "./tenant.js";

type EntryRow = typeof journalEntries.$inferSelect;
type AccountRow = typeof ledgerAccounts.$inferSelect;

export interface PostingRecord {
  id: string;
  accountId: string;
  accountType: AccountRow["type"];
  destinationId: string | null;
  customerId: string | null;
  asset: MovementAsset;
  /** Signed raw units: positive = debit, negative = credit. */
  amount: bigint;
}

export interface JournalEntryRecord {
  id: string;
  environment: Environment;
  type: EntryRow["type"];
  sourceType: string;
  sourceId: string;
  ledgerSeq: number;
  actorType: EntryRow["actorType"];
  actorId: string | null;
  reason: string | null;
  approvedBy: string | null;
  reversesEntryId: string | null;
  createdAt: Date;
  /** In the order they were posted. */
  postings: PostingRecord[];
}

const ASSET = {
  id: assets.id,
  displaySymbol: assets.displaySymbol,
  contractId: assets.contractId,
  decimals: assets.decimals,
};

const ENTRY = {
  id: journalEntries.id,
  environment: journalEntries.environment,
  type: journalEntries.type,
  sourceType: journalEntries.sourceType,
  sourceId: journalEntries.sourceId,
  ledgerSeq: journalEntries.ledgerSeq,
  actorType: journalEntries.actorType,
  actorId: journalEntries.actorId,
  reason: journalEntries.reason,
  approvedBy: journalEntries.approvedBy,
  reversesEntryId: journalEntries.reversesEntryId,
  createdAt: journalEntries.createdAt,
};

/** Adds the postings to entries, with one query for all of them. */
async function withPostings(tx: Tx, entries: Omit<JournalEntryRecord, "postings">[]): Promise<JournalEntryRecord[]> {
  if (entries.length === 0) return [];
  const rows = await tx
    .select({
      journalEntryId: ledgerPostings.journalEntryId,
      id: ledgerPostings.id,
      accountId: ledgerPostings.accountId,
      accountType: ledgerAccounts.type,
      destinationId: ledgerAccounts.destinationId,
      customerId: ledgerAccounts.customerId,
      asset: ASSET,
      amount: ledgerPostings.amount,
    })
    .from(ledgerPostings)
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerPostings.accountId))
    .innerJoin(assets, eq(assets.id, ledgerPostings.assetId))
    .where(
      inArray(
        ledgerPostings.journalEntryId,
        entries.map((entry) => entry.id),
      ),
    )
    .orderBy(asc(ledgerPostings.id));
  const byEntry = new Map<string, PostingRecord[]>();
  for (const { journalEntryId, ...posting } of rows) {
    const list = byEntry.get(journalEntryId) ?? [];
    list.push(posting);
    byEntry.set(journalEntryId, list);
  }
  return entries.map((entry) => ({ ...entry, postings: byEntry.get(entry.id) ?? [] }));
}

export interface JournalEntryFilters {
  limit: number;
  startingAfter?: string | undefined;
  type?: EntryRow["type"] | undefined;
  /** Entries caused by this deposit or outflow (any source type). */
  sourceId?: string | undefined;
  createdGte?: Date | undefined;
  createdLt?: Date | undefined;
  ledgerGte?: number | undefined;
  ledgerLt?: number | undefined;
}

/** A page of the tenant's journal entries with their postings, newest first. */
export async function listJournalEntries(
  tx: Tx,
  filters: JournalEntryFilters,
): Promise<{ entries: JournalEntryRecord[]; hasMore: boolean }> {
  const conditions: (SQL | undefined)[] = [
    filters.startingAfter === undefined ? undefined : lt(journalEntries.id, filters.startingAfter),
    filters.type === undefined ? undefined : eq(journalEntries.type, filters.type),
    filters.sourceId === undefined ? undefined : eq(journalEntries.sourceId, filters.sourceId),
    filters.createdGte === undefined ? undefined : gte(journalEntries.createdAt, filters.createdGte),
    filters.createdLt === undefined ? undefined : lt(journalEntries.createdAt, filters.createdLt),
    filters.ledgerGte === undefined ? undefined : gte(journalEntries.ledgerSeq, filters.ledgerGte),
    filters.ledgerLt === undefined ? undefined : lt(journalEntries.ledgerSeq, filters.ledgerLt),
  ];
  const rows = await tx
    .select(ENTRY)
    .from(journalEntries)
    .where(and(...conditions))
    .orderBy(desc(journalEntries.id))
    .limit(filters.limit + 1);
  const page = rows.slice(0, filters.limit);
  return { entries: await withPostings(tx, page), hasMore: rows.length > filters.limit };
}

/** The tenant's journal entries with these IDs (unknown IDs are left out). */
export async function loadJournalEntries(tx: Tx, ids: string[]): Promise<Map<string, JournalEntryRecord>> {
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select(ENTRY)
    .from(journalEntries)
    .where(inArray(journalEntries.id, [...new Set(ids)]));
  return new Map((await withPostings(tx, rows)).map((entry) => [entry.id, entry]));
}

export async function findJournalEntry(tx: Tx, id: string): Promise<JournalEntryRecord | undefined> {
  return (await loadJournalEntries(tx, [id])).get(id);
}

/**
 * Sum of the postings of the accounts that match `where`, optionally up to and including
 * `asOfLedger`. A subquery per account, so only those accounts' postings are read (from
 * ledger_postings_balance_idx alone); joining the two tables made PostgreSQL read every posting of
 * the business (P10-T02). Accounts without postings count as 0.
 */
const postingSum = (asOfLedger: number | undefined, where: SQL) =>
  sql<string>`coalesce(sum((
    SELECT sum(${ledgerPostings.amount}) FROM ${ledgerPostings} WHERE ${and(
      eq(ledgerPostings.accountId, ledgerAccounts.id),
      asOfLedger === undefined ? undefined : lte(ledgerPostings.ledgerSeq, asOfLedger),
    )}
  )) FILTER (WHERE ${where}), 0)::text`;

export interface CustomerBalanceRecord {
  asset: MovementAsset;
  /** Raw sum of the customer's liability account (credit-normal: owed money is negative). */
  sum: bigint;
}

/** One row per asset the customer has an account in, ordered by asset. */
export async function customerBalances(
  tx: Tx,
  customerId: string,
  asOfLedger?: number,
): Promise<CustomerBalanceRecord[]> {
  const rows = await tx
    .select({ asset: ASSET, sum: postingSum(asOfLedger, sql`true`) })
    .from(ledgerAccounts)
    .innerJoin(assets, eq(assets.id, ledgerAccounts.assetId))
    .where(and(eq(ledgerAccounts.type, "customer_liability"), eq(ledgerAccounts.customerId, customerId)))
    .groupBy(assets.id)
    .orderBy(asc(assets.id));
  return rows.map((row) => ({ asset: row.asset, sum: BigInt(row.sum) }));
}

export interface DestinationBalanceRecord {
  destinationId: string;
  asset: MovementAsset;
  /** Raw sums per account type (vault_holdings and unclassified_outflow are debit-normal, suspense credit-normal). */
  vaultHoldings: bigint;
  suspense: bigint;
  unclassifiedOutflow: bigint;
}

/** One row per destination and asset that has ledger accounts, ordered by destination, then asset. */
export async function destinationBalances(
  tx: Tx,
  filters: { destinationId?: string | undefined; assetId?: string | undefined; asOfLedger?: number | undefined },
): Promise<DestinationBalanceRecord[]> {
  const of = (type: AccountRow["type"]) => postingSum(filters.asOfLedger, eq(ledgerAccounts.type, type));
  const rows = await tx
    .select({
      destinationId: sql<string>`${ledgerAccounts.destinationId}`,
      asset: ASSET,
      vaultHoldings: of("vault_holdings"),
      suspense: of("suspense"),
      unclassifiedOutflow: of("unclassified_outflow"),
    })
    .from(ledgerAccounts)
    .innerJoin(assets, eq(assets.id, ledgerAccounts.assetId))
    .where(
      and(
        inArray(ledgerAccounts.type, ["vault_holdings", "suspense", "unclassified_outflow"]),
        filters.destinationId === undefined ? undefined : eq(ledgerAccounts.destinationId, filters.destinationId),
        filters.assetId === undefined ? undefined : eq(ledgerAccounts.assetId, filters.assetId),
      ),
    )
    .groupBy(ledgerAccounts.destinationId, assets.id)
    .orderBy(asc(ledgerAccounts.destinationId), asc(assets.id));
  return rows.map((row) => ({
    destinationId: row.destinationId,
    asset: row.asset,
    vaultHoldings: BigInt(row.vaultHoldings),
    suspense: BigInt(row.suspense),
    unclassifiedOutflow: BigInt(row.unclassifiedOutflow),
  }));
}
