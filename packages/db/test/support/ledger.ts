// Ledger rows for integration tests. The real posting code (P2-T08) lives in src; this only builds
// rows, also wrong ones, so tests can check what the database accepts.
import { newUuid, rawAmount } from "@centrava/core";
import * as schema from "../../src/schema/index.js";
import type { TenantPrincipal, Tx } from "../../src/tenant.js";
import type { TenantData } from "./tenants.js";

const { journalEntries, ledgerAccounts, ledgerPostings } = schema;

type AccountInsert = typeof ledgerAccounts.$inferInsert;
type EntryInsert = typeof journalEntries.$inferInsert;

/** The four accounts a tenant's first deposits and outflows need. */
export async function insertAccounts(tx: Tx, tenant: TenantPrincipal, data: TenantData, assetId: string) {
  const account = (
    type: AccountInsert["type"],
    normalBalance: AccountInsert["normalBalance"],
    scope: { destinationId: string } | { customerId: string },
  ) => ({ id: newUuid(), ...tenant, assetId, type, normalBalance, ...scope }) satisfies AccountInsert;
  const destination = { destinationId: data.destination.id };
  const vault = account("vault_holdings", "debit", destination);
  const customer = account("customer_liability", "credit", { customerId: data.customer.id });
  const suspense = account("suspense", "credit", destination);
  const outflow = account("unclassified_outflow", "debit", destination);
  await tx.insert(ledgerAccounts).values([vault, customer, suspense, outflow]);
  return { assetId, vault: vault.id, customer: customer.id, suspense: suspense.id, outflow: outflow.id };
}

export type Accounts = Awaited<ReturnType<typeof insertAccounts>>;

export function entryRow(tenant: TenantPrincipal, overrides: Partial<EntryInsert> = {}) {
  return {
    id: newUuid(),
    ...tenant,
    type: "deposit_credit",
    sourceType: "deposit",
    sourceId: newUuid(),
    ledgerSeq: 100,
    postingCount: 2,
    actorType: "system",
    ...overrides,
  } satisfies EntryInsert;
}

/** Inserts an entry and one posting per `[account, amount]`, without checking anything. */
export async function insertEntry(
  tx: Tx,
  entry: ReturnType<typeof entryRow>,
  assetId: string,
  postings: (readonly [accountId: string, amount: bigint])[],
): Promise<void> {
  await tx.insert(journalEntries).values(entry);
  if (postings.length > 0) await insertPostings(tx, entry, assetId, postings);
}

export async function insertPostings(
  tx: Tx,
  entry: ReturnType<typeof entryRow>,
  assetId: string,
  postings: (readonly [accountId: string, amount: bigint])[],
): Promise<void> {
  await tx.insert(ledgerPostings).values(
    postings.map(([accountId, amount]) => ({
      id: newUuid(),
      orgId: entry.orgId,
      environment: entry.environment,
      journalEntryId: entry.id,
      accountId,
      assetId,
      amount: rawAmount(amount),
      ledgerSeq: entry.ledgerSeq,
    })),
  );
}
