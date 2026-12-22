// Ledger persistence (P2-T08): entries built by @centrava/ledger are stored, accounts appear at
// their first posting, balances read back exactly, and parallel posting neither deadlocks nor loses
// money.
import { newUuid, type RawAmount, rawAmount, type Uuid } from "@centrava/core";
import {
  type AccountKey,
  buildDepositCredit,
  buildDepositSuspense,
  buildInternalTransfer,
  buildManualAttribution,
  buildOutflow,
  buildOutflowClassification,
  buildReversal,
  customerLiability,
  type JournalEntryDraft,
  suspense,
  unclassifiedOutflow,
  vaultHoldings,
} from "@centrava/ledger";
import { and, count, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { balanceOf, loadJournalEntry, postJournalEntry } from "../../src/ledger.js";
import { runMigrations } from "../../src/migrate.js";
import * as schema from "../../src/schema/index.js";
import {
  type AppDatabase,
  createAppDatabase,
  createSystemDatabase,
  type SystemDatabase,
  type TenantPrincipal,
} from "../../src/tenant.js";
import { customerRow, destinationRow } from "../factories.js";
import { DENIED, expectPgError, FOREIGN_KEY } from "../support/errors.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";
import { createTenantData, insertAsset, insertOrganization, type TenantData } from "../support/tenants.js";

const { customers, destinationAssets, destinations, journalEntries, ledgerAccounts } = schema;

const A: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
const B: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
const XLM = newUuid() as Uuid;
const OTHER_ASSET = newUuid() as Uuid;
const OPS = { type: "user", id: newUuid() } as const;
const n = (value: bigint): RawAmount => rawAmount(value);

let database: TestDatabase;
let app: AppDatabase;
let system: SystemDatabase;
let a: TenantData;
let b: TenantData;

const post = (draft: JournalEntryDraft, tenant = A) => system.systemTx((tx) => postJournalEntry(tx, tenant, draft));
/** Reads through the API role, under row-level security. */
const balance = (account: AccountKey, asOfLedger?: number, tenant = A, assetId = XLM) =>
  app.tenantTx(tenant, (tx) => balanceOf(tx, tenant, account, assetId, asOfLedger));

async function addDestination(tenant: TenantPrincipal): Promise<Uuid> {
  const destination = destinationRow(tenant);
  await app.tenantTx(tenant, async (tx) => {
    await tx.insert(destinations).values(destination);
    await tx
      .insert(destinationAssets)
      .values({ ...tenant, destinationId: destination.id, assetId: XLM, network: destination.network });
  });
  return destination.id as Uuid;
}

async function addCustomer(tenant: TenantPrincipal): Promise<Uuid> {
  const customer = customerRow(tenant);
  await app.tenantTx(tenant, (tx) => tx.insert(customers).values(customer));
  return customer.id as Uuid;
}

const accountCount = (tenant: TenantPrincipal) =>
  system.systemTx(async (tx) => {
    const [row] = await tx
      .select({ value: count() })
      .from(ledgerAccounts)
      .where(and(eq(ledgerAccounts.orgId, tenant.orgId), eq(ledgerAccounts.environment, tenant.environment)));
    return row?.value ?? 0;
  });

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  app = createAppDatabase({ url: database.urls.app, applicationName: "test-api" });
  system = createSystemDatabase({ url: database.urls.system, applicationName: "test-worker" });
  await insertOrganization(database, A.orgId, "org-a");
  await insertOrganization(database, B.orgId, "org-b");
  const native = { network: "stellar:testnet", verified: true } as const;
  await insertAsset(database, { id: XLM, kind: "sac_native", code: "XLM", ...native });
  await insertAsset(database, {
    id: OTHER_ASSET,
    kind: "sac_native",
    code: "XLM",
    network: "stellar:mainnet",
    verified: true,
  });
  a = await createTenantData(app, A, XLM);
  b = await createTenantData(app, B, XLM);
});

afterAll(async () => {
  await app?.close();
  await system?.close();
  await database?.stop();
});

describe("the worked example (ledger-and-reconciliation.md §3)", () => {
  it("stores every entry and reads the balances back exactly", async () => {
    const vault = a.destination.id as Uuid;
    const alice = a.customer.id as Uuid;
    const bob = await addCustomer(A);
    const unknownDeposit = newUuid();
    const withdrawal = newUuid();
    const deposit = { destinationId: vault, assetId: XLM };
    await post(
      buildDepositCredit({ ...deposit, depositId: newUuid(), customerId: alice, amount: n(100n), ledgerSeq: 1 }),
    );
    await post(buildDepositSuspense({ ...deposit, depositId: unknownDeposit, amount: n(50n), ledgerSeq: 2 }));
    await post(buildOutflow({ ...deposit, outflowId: withdrawal, amount: n(30n), ledgerSeq: 3 }));
    await post(
      buildManualAttribution({
        ...deposit,
        depositId: unknownDeposit,
        customerId: bob,
        amount: n(50n),
        actor: OPS,
        reason: "bob sent the transaction hash",
        ledgerSeq: 4,
      }),
    );
    await post(
      buildOutflowClassification({
        ...deposit,
        outflowId: withdrawal,
        customerId: alice,
        amount: n(30n),
        actor: OPS,
        ledgerSeq: 5,
      }),
    );

    expect(await balance(vaultHoldings(vault))).toBe(120n);
    expect(await balance(customerLiability(alice))).toBe(-70n);
    expect(await balance(customerLiability(bob))).toBe(-50n);
    expect(await balance(suspense(vault))).toBe(0n);
    expect(await balance(unclassifiedOutflow(vault))).toBe(0n);
    // As of ledger 3: before the two manual entries.
    expect(await balance(customerLiability(alice), 3)).toBe(-100n);
    expect(await balance(suspense(vault), 3)).toBe(-50n);
    expect(await balance(unclassifiedOutflow(vault), 3)).toBe(30n);
    // Five accounts, each created once at its first posting.
    expect(await accountCount(A)).toBe(5);
    // Another tenant sees nothing, and a never-used account is 0.
    expect(await balance(vaultHoldings(vault), undefined, B)).toBe(0n);
    expect(await balance(customerLiability(newUuid()))).toBe(0n);
  });
});

describe("postJournalEntry", () => {
  it("refuses a second entry for the same chain event and leaves the books unchanged", async () => {
    const vault = await addDestination(A);
    const draft = buildDepositSuspense({
      depositId: newUuid(),
      destinationId: vault,
      assetId: XLM,
      amount: n(9n),
      ledgerSeq: 7,
    });
    const { entryId } = await post(draft);
    await expect(post(draft)).rejects.toMatchObject({ code: "conflict" });
    expect(await balance(vaultHoldings(vault))).toBe(9n);
    const stored = await system.systemTx((tx) => loadJournalEntry(tx, A, entryId));
    expect(stored).toMatchObject({ id: entryId, type: "deposit_suspense", ledgerSeq: 7, actor: { type: "system" } });
    expect(stored.postings.map((p) => p.amount).sort()).toEqual([-9n, 9n]);
  });

  it("checks the draft before touching the database", async () => {
    const draft = buildDepositSuspense({
      depositId: newUuid(),
      destinationId: a.destination.id as Uuid,
      assetId: XLM,
      amount: n(5n),
      ledgerSeq: 1,
    });
    const unbalanced = {
      ...draft,
      postings: [draft.postings[0], { ...draft.postings[1], amount: n(-4n) }],
    } as JournalEntryDraft;
    await expect(post(unbalanced)).rejects.toMatchObject({
      code: "invariant_violation",
      details: { rule: "unbalanced" },
    });
  });

  it("reverses a manual entry exactly once, and only with the exact negation", async () => {
    const vault = await addDestination(A);
    const carol = await addCustomer(A);
    const depositId = newUuid();
    await post(buildDepositSuspense({ depositId, destinationId: vault, assetId: XLM, amount: n(40n), ledgerSeq: 10 }));
    const { entryId } = await post(
      buildManualAttribution({
        depositId,
        destinationId: vault,
        customerId: carol,
        assetId: XLM,
        amount: n(40n),
        actor: OPS,
        reason: "looked right",
        ledgerSeq: 11,
      }),
    );
    expect(await balance(customerLiability(carol))).toBe(-40n);

    const original = await system.systemTx((tx) => loadJournalEntry(tx, A, entryId));
    const reversal = buildReversal(original, { actor: OPS, reason: "wrong customer", ledgerSeq: 12 });
    // A tampered reversal is refused against the stored original.
    const tampered = { ...reversal, postings: reversal.postings.map((p) => ({ ...p, amount: n(p.amount * 2n) })) };
    await expect(post(tampered)).rejects.toMatchObject({
      code: "invariant_violation",
      details: { rule: "reversal_negates" },
    });

    await post(reversal);
    expect(await balance(customerLiability(carol))).toBe(0n);
    expect(await balance(suspense(vault))).toBe(-40n);
    await expect(post(reversal)).rejects.toMatchObject({ code: "conflict" });
    await expect(post({ ...reversal, reversesEntryId: newUuid() })).rejects.toMatchObject({
      code: "resource_not_found",
    });
  });

  it("cannot reach another tenant's customer, or an asset not allowed for the destination", async () => {
    await expectPgError(
      post(
        buildDepositCredit({
          depositId: newUuid(),
          destinationId: a.destination.id as Uuid,
          customerId: b.customer.id as Uuid,
          assetId: XLM,
          amount: n(1n),
          ledgerSeq: 1,
        }),
      ),
      FOREIGN_KEY,
      /ledger_accounts_customer_fk/,
    );
    await expectPgError(
      post(
        buildDepositSuspense({
          depositId: newUuid(),
          destinationId: a.destination.id as Uuid,
          assetId: OTHER_ASSET,
          amount: n(1n),
          ledgerSeq: 1,
        }),
      ),
      FOREIGN_KEY,
      /ledger_accounts_allowed_asset_fk/,
    );
  });

  it("is refused for the API role, which can only read the ledger", async () => {
    const draft = buildDepositSuspense({
      depositId: newUuid(),
      destinationId: a.destination.id as Uuid,
      assetId: XLM,
      amount: n(1n),
      ledgerSeq: 1,
    });
    await expectPgError(
      app.tenantTx(A, (tx) => postJournalEntry(tx, A, draft)),
      DENIED,
      /permission denied/,
    );
  });
});

describe("concurrent posting", () => {
  it.each([1, 2, 3])(
    "10 parallel transactions creating the same accounts: correct balances, no deadlocks (round %i)",
    async (round) => {
      const tenant: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
      await insertOrganization(database, tenant.orgId, `concurrency-${round}`);
      const [d1, d2] = [await addDestination(tenant), await addDestination(tenant)];
      const people = [await addCustomer(tenant), await addCustomer(tenant), await addCustomer(tenant)];

      // Deposits for three customers into one new vault: every account is created by a race.
      await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          post(
            buildDepositCredit({
              depositId: newUuid(),
              destinationId: d1,
              customerId: people[i % 3] as Uuid,
              assetId: XLM,
              amount: n(BigInt(i + 1)),
              ledgerSeq: 100 + i,
            }),
            tenant,
          ),
        ),
      );
      // Transfers in both directions at once (d2's vault account is new): 5 × 5 to d2, 5 × 1 back.
      await Promise.all(
        Array.from({ length: 10 }, (_, i) => {
          const forward = i % 2 === 0;
          return post(
            buildInternalTransfer({
              outflowId: newUuid(),
              destinationId: forward ? d1 : d2,
              toDestinationId: forward ? d2 : d1,
              assetId: XLM,
              amount: n(forward ? 5n : 1n),
              ledgerSeq: 200 + i,
            }),
            tenant,
          );
        }),
      );

      const read = (account: AccountKey) => app.tenantTx(tenant, (tx) => balanceOf(tx, tenant, account, XLM));
      // 1 + 2 + … + 10 = 55 deposited; 5 × 5 moved to d2, 5 × 1 moved back.
      expect(await read(vaultHoldings(d1))).toBe(55n - 25n + 5n);
      expect(await read(vaultHoldings(d2))).toBe(25n - 5n);
      // Customer i % 3: 0 → 1+4+7+10, 1 → 2+5+8, 2 → 3+6+9.
      expect(await Promise.all(people.map((c) => read(customerLiability(c))))).toEqual([-22n, -15n, -18n]);
      // Exactly one row per account scope: 2 vaults + 3 customers.
      expect(await accountCount(tenant)).toBe(5);
      const entries = await system.systemTx((tx) =>
        tx.select({ value: count() }).from(journalEntries).where(eq(journalEntries.orgId, tenant.orgId)),
      );
      expect(entries[0]?.value).toBe(20);
    },
  );

  it("transfers in opposite directions between two new vaults never deadlock", async () => {
    const tenant: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
    await insertOrganization(database, tenant.orgId, "opposite-directions");
    // Each pair starts with no accounts, so both transactions create both vault accounts, in
    // opposite posting order. Account rows are created in sorted order, so one simply waits.
    for (let pair = 0; pair < 15; pair += 1) {
      const [d1, d2] = [await addDestination(tenant), await addDestination(tenant)];
      await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          post(
            buildInternalTransfer({
              outflowId: newUuid(),
              destinationId: i % 2 === 0 ? d1 : d2,
              toDestinationId: i % 2 === 0 ? d2 : d1,
              assetId: XLM,
              amount: n(1n),
              ledgerSeq: 300 + i,
            }),
            tenant,
          ),
        ),
      );
      const read = (account: AccountKey) => app.tenantTx(tenant, (tx) => balanceOf(tx, tenant, account, XLM));
      expect([await read(vaultHoldings(d1)), await read(vaultHoldings(d2))]).toEqual([0n, 0n]);
    }
    expect(await accountCount(tenant)).toBe(30);
  });
});
