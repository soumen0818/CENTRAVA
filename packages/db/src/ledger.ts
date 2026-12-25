// Ledger persistence (ledger-and-reconciliation.md §4–§5): stores journal entry drafts built by
// @centrava/ledger and reads balances back. Writing needs centrava_system (the API role can only read
// the ledger), so the tenant is passed explicitly and every row carries it; tenant-safe foreign keys
// stop an entry from touching another tenant's accounts.
import { DomainError, newUuid, type Uuid } from "@centrava/core";
import {
  type AccountKey,
  accountScopeString,
  assertBalanced,
  assertReverses,
  type JournalEntry,
  type JournalEntryDraft,
  NORMAL_BALANCE,
  type Posting,
} from "@centrava/ledger";
import { and, eq, isNull, lte, or, sql } from "drizzle-orm";
import { journalEntries, ledgerAccounts, ledgerPostings } from "./schema/index.js";
import type { TenantPrincipal, Tx } from "./tenant.js";

export interface PostedEntry {
  readonly entryId: Uuid;
  /** Account row ID per `accountScopeString(account, assetId)`. */
  readonly accountIds: ReadonlyMap<string, Uuid>;
}

type AccountRow = typeof ledgerAccounts.$inferSelect;

function scopeColumns(key: AccountKey): { destinationId: string | null; customerId: string | null } {
  switch (key.type) {
    case "customer_liability":
      return { destinationId: null, customerId: key.customerId };
    case "treasury_out":
      return { destinationId: null, customerId: null };
    default:
      return { destinationId: key.destinationId, customerId: null };
  }
}

/** Rebuilds the account key of a stored account (the inverse of `scopeColumns`). */
function keyOf(row: Pick<AccountRow, "type" | "destinationId" | "customerId">): AccountKey {
  switch (row.type) {
    case "customer_liability":
      return { type: row.type, customerId: row.customerId as Uuid };
    case "treasury_out":
      return { type: row.type };
    case "vault_holdings":
    case "suspense":
    case "unclassified_outflow":
      return { type: row.type, destinationId: row.destinationId as Uuid };
    default:
      throw new DomainError("invariant_violation", `ledger account type ${row.type} has no account key`);
  }
}

/** The stored accounts of these scopes: `accountScopeString` → ID. */
async function findAccounts(
  tx: Tx,
  tenant: TenantPrincipal,
  scopes: readonly string[],
  wanted: ReadonlyMap<string, Posting>,
): Promise<Map<string, Uuid>> {
  const stored = await tx
    .select({
      id: ledgerAccounts.id,
      assetId: ledgerAccounts.assetId,
      type: ledgerAccounts.type,
      destinationId: ledgerAccounts.destinationId,
      customerId: ledgerAccounts.customerId,
    })
    .from(ledgerAccounts)
    .where(
      or(
        ...scopes.map((scope) => {
          const { account, assetId } = wanted.get(scope) as Posting;
          const { destinationId, customerId } = scopeColumns(account);
          return and(
            eq(ledgerAccounts.orgId, tenant.orgId),
            eq(ledgerAccounts.environment, tenant.environment),
            eq(ledgerAccounts.assetId, assetId),
            eq(ledgerAccounts.type, account.type),
            destinationId === null
              ? isNull(ledgerAccounts.destinationId)
              : eq(ledgerAccounts.destinationId, destinationId),
            customerId === null ? isNull(ledgerAccounts.customerId) : eq(ledgerAccounts.customerId, customerId),
          );
        }),
      ),
    );
  return new Map(stored.map((row) => [accountScopeString(keyOf(row), row.assetId as Uuid), row.id as Uuid]));
}

/**
 * Returns the account IDs for the given postings, creating missing accounts. Rows are inserted in
 * a fixed (sorted) order so two transactions creating the same accounts wait for each other instead
 * of deadlocking. `ON CONFLICT DO NOTHING` waits for a concurrent insert of the same scope to commit;
 * the following SELECT (a new snapshot under READ COMMITTED) then sees that row.
 */
async function ensureAccounts(
  tx: Tx,
  tenant: TenantPrincipal,
  postings: readonly Posting[],
): Promise<Map<string, Uuid>> {
  const wanted = new Map<string, Posting>();
  for (const posting of postings) wanted.set(accountScopeString(posting.account, posting.assetId), posting);
  const scopes = [...wanted.keys()].sort();

  // Nearly always every account exists already. Each one is looked up by its exact scope (the unique
  // index): a business has one liability account per customer, so anything wider reads them all.
  const ids = await findAccounts(tx, tenant, scopes, wanted);
  const missing = scopes.filter((scope) => !ids.has(scope));
  if (missing.length > 0) {
    const rows = missing.map((scope) => {
      const { account, assetId } = wanted.get(scope) as Posting;
      return {
        id: newUuid(),
        ...tenant,
        assetId,
        type: account.type,
        normalBalance: NORMAL_BALANCE[account.type],
        ...scopeColumns(account),
      };
    });
    await tx.insert(ledgerAccounts).values(rows).onConflictDoNothing();
    // Read back: another transaction may have created one in the meantime, with its own ID.
    for (const [scope, id] of await findAccounts(tx, tenant, missing, wanted)) ids.set(scope, id);
  }
  for (const scope of scopes) {
    if (!ids.has(scope)) throw new DomainError("invariant_violation", `ledger account ${scope} was not created`);
  }
  return ids;
}

/** Loads a stored entry with its postings, as `buildReversal` and `assertReverses` expect it. */
export async function loadJournalEntry(tx: Tx, tenant: TenantPrincipal, entryId: Uuid): Promise<JournalEntry> {
  const [entry] = await tx
    .select()
    .from(journalEntries)
    .where(
      and(
        eq(journalEntries.orgId, tenant.orgId),
        eq(journalEntries.environment, tenant.environment),
        eq(journalEntries.id, entryId),
      ),
    );
  if (entry === undefined) throw new DomainError("resource_not_found", "journal entry not found");
  const postings = await tx
    .select({
      amount: ledgerPostings.amount,
      assetId: ledgerPostings.assetId,
      type: ledgerAccounts.type,
      destinationId: ledgerAccounts.destinationId,
      customerId: ledgerAccounts.customerId,
    })
    .from(ledgerPostings)
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerPostings.accountId))
    .where(eq(ledgerPostings.journalEntryId, entry.id))
    .orderBy(ledgerPostings.id);
  return {
    id: entry.id as Uuid,
    type: entry.type,
    source: { type: entry.sourceType, id: entry.sourceId as Uuid },
    ledgerSeq: entry.ledgerSeq,
    actor:
      entry.actorId === null
        ? { type: "system" }
        : { type: entry.actorType as "user" | "api_key", id: entry.actorId as Uuid },
    ...(entry.reason === null ? {} : { reason: entry.reason }),
    ...(entry.approvedBy === null ? {} : { approvedBy: entry.approvedBy as Uuid }),
    ...(entry.reversesEntryId === null ? {} : { reversesEntryId: entry.reversesEntryId as Uuid }),
    postings: postings.map((p) => ({ account: keyOf(p), assetId: p.assetId as Uuid, amount: p.amount })),
  };
}

function constraintOf(error: unknown): string | undefined {
  const cause = (error as { cause?: { code?: string; constraint?: string } }).cause;
  return cause?.code === "23505" ? cause.constraint : undefined;
}

/**
 * Stores one journal entry and its postings inside the caller's transaction, creating accounts at
 * their first posting. The draft is checked again (`assertBalanced`; for a reversal, against the
 * stored original), and the database checks balance and completeness at COMMIT.
 *
 * A second original entry for the same source, or a second reversal of an entry, throws
 * `DomainError("conflict")`. The transaction is then aborted and must be rolled back.
 */
export async function postJournalEntry(
  tx: Tx,
  tenant: TenantPrincipal,
  draft: JournalEntryDraft,
  options: { readonly entryId?: Uuid } = {},
): Promise<PostedEntry> {
  assertBalanced(draft);
  if (draft.reversesEntryId !== undefined) {
    assertReverses(draft, await loadJournalEntry(tx, tenant, draft.reversesEntryId));
  }
  const accountIds = await ensureAccounts(tx, tenant, draft.postings);
  const entryId = options.entryId ?? newUuid();

  try {
    await tx.insert(journalEntries).values({
      id: entryId,
      ...tenant,
      type: draft.type,
      sourceType: draft.source.type,
      sourceId: draft.source.id,
      ledgerSeq: draft.ledgerSeq,
      postingCount: draft.postings.length,
      actorType: draft.actor.type,
      actorId: draft.actor.type === "system" ? null : draft.actor.id,
      reason: draft.reason ?? null,
      approvedBy: draft.approvedBy ?? null,
      reversesEntryId: draft.reversesEntryId ?? null,
    });
  } catch (error) {
    const constraint = constraintOf(error);
    if (constraint === "journal_entries_source_unique") {
      throw new DomainError("conflict", `a ${draft.type} entry for this ${draft.source.type} already exists`, {
        details: { entryType: draft.type },
        cause: error,
      });
    }
    if (constraint === "journal_entries_reverses_unique") {
      throw new DomainError("conflict", "this journal entry has already been reversed", { cause: error });
    }
    throw error;
  }

  await tx.insert(ledgerPostings).values(
    draft.postings.map((posting) => ({
      id: newUuid(),
      ...tenant,
      journalEntryId: entryId,
      accountId: accountIds.get(accountScopeString(posting.account, posting.assetId)) as Uuid,
      assetId: posting.assetId,
      amount: posting.amount,
      ledgerSeq: draft.ledgerSeq,
    })),
  );
  return { entryId, accountIds };
}

/**
 * The signed balance of one account (debit +, credit −), optionally counting only postings up to
 * `asOfLedger`. An account that has never been posted to has balance 0. Works in `tenantTx` (under
 * row-level security) and in `systemTx`; the tenant filter is explicit either way.
 */
export async function balanceOf(
  tx: Tx,
  tenant: TenantPrincipal,
  account: AccountKey,
  assetId: Uuid,
  asOfLedger?: number,
): Promise<bigint> {
  const { destinationId, customerId } = scopeColumns(account);
  const [row] = await tx
    .select({ total: sql<string>`coalesce(sum(${ledgerPostings.amount}), 0)::text` })
    .from(ledgerPostings)
    .innerJoin(
      ledgerAccounts,
      and(
        eq(ledgerPostings.orgId, ledgerAccounts.orgId),
        eq(ledgerPostings.environment, ledgerAccounts.environment),
        eq(ledgerPostings.accountId, ledgerAccounts.id),
      ),
    )
    .where(
      and(
        eq(ledgerAccounts.orgId, tenant.orgId),
        eq(ledgerAccounts.environment, tenant.environment),
        eq(ledgerAccounts.assetId, assetId),
        eq(ledgerAccounts.type, account.type),
        destinationId === null ? isNull(ledgerAccounts.destinationId) : eq(ledgerAccounts.destinationId, destinationId),
        customerId === null ? isNull(ledgerAccounts.customerId) : eq(ledgerAccounts.customerId, customerId),
        asOfLedger === undefined ? undefined : lte(ledgerPostings.ledgerSeq, asOfLedger),
      ),
    );
  return BigInt(row?.total ?? "0");
}
