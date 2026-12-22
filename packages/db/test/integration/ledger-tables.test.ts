// Ledger tables (P2-T05): entries balance and are complete, and nothing in the ledger ever changes.
import { newUuid } from "@centrava/core";
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../../src/migrate.js";
import * as schema from "../../src/schema/index.js";
import {
  type AppDatabase,
  createAppDatabase,
  createSystemDatabase,
  type SystemDatabase,
  type TenantPrincipal,
  type Tx,
} from "../../src/tenant.js";
import { customerRow, fakeAddress } from "../factories.js";
import { CHECK, DENIED, expectPgError, FOREIGN_KEY, UNIQUE } from "../support/errors.js";
import { type Accounts, entryRow, insertAccounts, insertEntry, insertPostings } from "../support/ledger.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";
import { createTenantData, insertAsset, insertOrganization, type TenantData } from "../support/tenants.js";

const { customers, destinationAssets, journalEntries, ledgerAccounts, ledgerPostings } = schema;

const A: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
const B: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
const XLM = newUuid();
const USDC = newUuid();

let database: TestDatabase;
let app: AppDatabase;
let system: SystemDatabase;
let a: TenantData;
let b: TenantData;
let accounts: Accounts;
let usdc: Accounts;
let accountsB: Accounts;

/** Posts one entry in its own transaction. */
const post = (
  entry: ReturnType<typeof entryRow>,
  postings: (readonly [string, bigint])[],
  assetId = XLM,
): Promise<void> => system.systemTx((tx) => insertEntry(tx, entry, assetId, postings));

async function sumOf(tx: Tx, accountId: string, asOfLedger = 2_147_483_647): Promise<bigint> {
  const result = await tx.execute<{ total: string }>(
    sql`select coalesce(sum(amount), 0)::text as total from ledger_postings
        where account_id = ${accountId} and ledger_seq <= ${asOfLedger}`,
  );
  return BigInt(result.rows[0]?.total ?? "");
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  app = createAppDatabase({ url: database.urls.app, applicationName: "test-api" });
  system = createSystemDatabase({ url: database.urls.system, applicationName: "test-worker" });
  await insertOrganization(database, A.orgId, "org-a");
  await insertOrganization(database, B.orgId, "org-b");
  await insertAsset(database, {
    id: XLM,
    network: "stellar:testnet",
    kind: "sac_native",
    code: "XLM",
    verified: true,
  });
  await insertAsset(database, {
    id: USDC,
    network: "stellar:testnet",
    kind: "sac_classic",
    code: "USDC",
    issuer: fakeAddress("G"),
    verified: true,
  });
  a = await createTenantData(app, A, XLM);
  b = await createTenantData(app, B, XLM);
  await app.tenantTx(A, (tx) =>
    tx
      .insert(destinationAssets)
      .values({ ...A, destinationId: a.destination.id, assetId: USDC, network: "stellar:testnet" }),
  );
  await system.systemTx(async (tx) => {
    accounts = await insertAccounts(tx, A, a, XLM);
    usdc = await insertAccounts(tx, A, a, USDC);
    accountsB = await insertAccounts(tx, B, b, XLM);
  });
});

afterAll(async () => {
  await app?.close();
  await system?.close();
  await database?.stop();
});

describe("entries must balance", () => {
  it("accepts a balanced entry", async () => {
    const entry = entryRow(A);
    await post(entry, [
      [accounts.vault, 500n],
      [accounts.customer, -500n],
    ]);
  });

  it("rolls back an unbalanced entry at commit, leaving nothing behind", async () => {
    const entry = entryRow(A);
    await expectPgError(
      post(entry, [
        [accounts.vault, 500n],
        [accounts.customer, -499n],
      ]),
      CHECK,
      /does not balance/,
    );
    const left = await system.systemTx((tx) =>
      tx.execute(sql`select 1 from journal_entries where id = ${entry.id}
        union all select 1 from ledger_postings where journal_entry_id = ${entry.id}`),
    );
    expect(left.rowCount).toBe(0);
  });

  it("the error comes at commit, not while the postings are still arriving", async () => {
    let reachedEnd = false;
    await expectPgError(
      system.systemTx(async (tx) => {
        await insertEntry(tx, entryRow(A), XLM, [[accounts.vault, 5n]]);
        reachedEnd = true;
      }),
      CHECK,
      /must have exactly 2 posting\(s\) but has 1/,
    );
    expect(reachedEnd).toBe(true);
  });

  it("refuses an entry whose total is zero only across different assets", async () => {
    await expectPgError(
      system.systemTx(async (tx) => {
        const entry = entryRow(A);
        await insertEntry(tx, entry, XLM, [[accounts.vault, 5n]]);
        await insertPostings(tx, entry, USDC, [[usdc.customer, -5n]]);
      }),
      CHECK,
      /does not balance/,
    );
  });

  it("accepts several assets when each balances on its own", async () => {
    await system.systemTx(async (tx) => {
      const entry = entryRow(A, { postingCount: 4 });
      await insertEntry(tx, entry, XLM, [
        [accounts.vault, 5n],
        [accounts.customer, -5n],
      ]);
      await insertPostings(tx, entry, USDC, [
        [usdc.vault, 7n],
        [usdc.customer, -7n],
      ]);
    });
  });

  it("refuses an entry without postings", async () => {
    await expectPgError(post(entryRow(A), []), CHECK, /but has 0/);
  });

  it("sums the largest i128 amounts without overflow", async () => {
    const max = 2n ** 127n - 1n;
    await post(entryRow(A, { postingCount: 4 }), [
      [accounts.vault, max],
      [accounts.vault, max],
      [accounts.customer, -max],
      [accounts.customer, -max],
    ]);
    const total = await system.systemTx((tx) => sumOf(tx, accounts.vault));
    expect(total).toBeGreaterThanOrEqual(2n * max);
  });

  it("a balanced pair cannot be added to an entry that is already committed", async () => {
    const entry = entryRow(A);
    await post(entry, [
      [accounts.vault, 10n],
      [accounts.customer, -10n],
    ]);
    await expectPgError(
      system.systemTx((tx) =>
        insertPostings(tx, entry, XLM, [
          [accounts.customer, 1000n],
          [accounts.suspense, -1000n],
        ]),
      ),
      CHECK,
      /must have exactly 2 posting\(s\) but has 4/,
    );
  });
});

describe("the ledger is immutable", () => {
  const TABLES = ["ledger_accounts", "journal_entries", "ledger_postings"];
  const statements = TABLES.flatMap((table) => [
    `update ${table} set created_at = now()`,
    `delete from ${table}`,
    `truncate ${table} cascade`,
  ]).map((statement) => statement.replace("ledger_postings set created_at = now()", "ledger_postings set amount = 1"));

  it.each(statements)("no service role can run: %s", async (statement) => {
    await expectPgError(
      app.tenantTx(A, (tx) => tx.execute(sql.raw(statement))),
      DENIED,
      /permission denied/,
    );
    await expectPgError(
      system.systemTx((tx) => tx.execute(sql.raw(statement))),
      DENIED,
      /permission denied/,
    );
  });

  it.each(statements)("not even the owner or a superuser can run: %s", async (statement) => {
    for (const url of [database.urls.owner, database.urls.superuser]) {
      const client = new pg.Client({ connectionString: url });
      await client.connect();
      try {
        await client.query(
          "select set_config('app.org_id', $1, false), set_config('app.environment', 'testnet', false)",
          [A.orgId],
        );
        await expect(client.query(statement)).rejects.toThrow(/is not allowed: rows are immutable/);
      } finally {
        await client.end();
      }
    }
  });
});

describe("accounts", () => {
  const account = (overrides: Partial<typeof ledgerAccounts.$inferInsert>) =>
    system.systemTx((tx) =>
      tx.insert(ledgerAccounts).values({
        id: newUuid(),
        ...A,
        assetId: XLM,
        type: "vault_holdings",
        normalBalance: "debit",
        destinationId: a.destination.id,
        ...overrides,
      }),
    );

  it("exist once per scope, also when parts of the scope are empty", async () => {
    await expectPgError(account({}), UNIQUE, /ledger_accounts_scope_unique/);
    const treasury = { type: "treasury_out", destinationId: null } as const;
    await account(treasury);
    await expectPgError(account(treasury), UNIQUE, /ledger_accounts_scope_unique/);
  });

  it.each<[string, () => Partial<typeof ledgerAccounts.$inferInsert>]>([
    ["vault holdings without a destination", () => ({ destinationId: null })],
    ["vault holdings with a credit side", () => ({ normalBalance: "credit" })],
    ["a customer liability without a customer", () => ({ type: "customer_liability", normalBalance: "credit" })],
    [
      "suspense that names a customer",
      () => ({ type: "suspense", normalBalance: "credit", customerId: a.customer.id }),
    ],
  ])("reject %s", async (_name, overrides) => {
    await expectPgError(account(overrides()), CHECK, /ledger_accounts_type_check/);
  });

  it("reject another tenant's destination or customer, and assets not on the allow-list", async () => {
    await expectPgError(account({ destinationId: b.destination.id }), FOREIGN_KEY, /ledger_accounts_/);
    await expectPgError(
      account({
        type: "customer_liability",
        normalBalance: "credit",
        destinationId: null,
        customerId: b.customer.id,
      }),
      FOREIGN_KEY,
      /ledger_accounts_customer_fk/,
    );
    await expectPgError(
      account({ ...B, destinationId: b.destination.id, assetId: USDC }),
      FOREIGN_KEY,
      /ledger_accounts_allowed_asset_fk/,
    );
  });
});

describe("entries and postings", () => {
  const balanced = (): (readonly [string, bigint])[] => [
    [accounts.vault, 1n],
    [accounts.customer, -1n],
  ];

  it("one source event has one original entry, even when 10 workers post it at once", async () => {
    const sourceId = newUuid();
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => post(entryRow(A, { sourceId }), balanced())),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    await expectPgError(
      // The same deposit cannot also go to suspense.
      post(entryRow(A, { sourceId, type: "deposit_suspense" }), balanced()),
      UNIQUE,
      /journal_entries_source_unique/,
    );
  });

  it("a later correction may refer to the same source, but reverses an entry only once", async () => {
    const original = entryRow(A, {
      type: "manual_attribution",
      sourceId: newUuid(),
      actorType: "user",
      actorId: newUuid(),
      reason: "customer sent proof",
    });
    await post(original, balanced());
    const reversal = () =>
      entryRow(A, {
        ...original,
        id: newUuid(),
        type: "reversal",
        reversesEntryId: original.id,
        reason: "wrong customer",
      });
    const opposite: (readonly [string, bigint])[] = [
      [accounts.vault, -1n],
      [accounts.customer, 1n],
    ];
    await post(reversal(), opposite);
    await expectPgError(post(reversal(), opposite), UNIQUE, /journal_entries_reverses_unique/);
  });

  const user = { actorType: "user", actorId: newUuid() } as const;
  it.each<[string, Partial<typeof journalEntries.$inferInsert>, RegExp]>([
    ["a chain entry written by a person", user, /chain_derived_check/],
    ["a person without an ID", { type: "manual_attribution", reason: "x", actorType: "user" }, /actor_check/],
    ["a manual attribution without a reason", { type: "manual_attribution", ...user }, /reason_check/],
    ["a blank reason", { type: "manual_attribution", ...user, reason: "  " }, /reason_check/],
    ["a reversal of nothing", { type: "reversal", ...user, reason: "x" }, /reversal_check/],
    ["a deposit entry with an outflow source", { sourceType: "outflow" }, /source_check/],
    ["fewer than two postings", { postingCount: 1 }, /posting_count_check/],
  ])("entries reject %s", async (_name, overrides, constraint) => {
    await expectPgError(post(entryRow(A, overrides), balanced()), CHECK, constraint);
  });

  it("postings reject zero, another tenant's account and an account of another asset", async () => {
    await expectPgError(
      post(entryRow(A), [
        [accounts.vault, 0n],
        [accounts.customer, 0n],
      ]),
      CHECK,
      /ledger_postings_amount_check/,
    );
    await expectPgError(
      post(entryRow(A), [
        [accounts.vault, 1n],
        [accountsB.customer, -1n],
      ]),
      FOREIGN_KEY,
      /ledger_postings_account_fk/,
    );
    await expectPgError(
      post(entryRow(A), [
        [accounts.vault, 1n],
        [usdc.customer, -1n],
      ]),
      FOREIGN_KEY,
      /ledger_postings_account_fk/,
    );
  });

  it("a posting's ledger must be its entry's ledger", async () => {
    const entry = entryRow(A);
    await expectPgError(
      system.systemTx(async (tx) => {
        await tx.insert(journalEntries).values(entry);
        await insertPostings(tx, { ...entry, ledgerSeq: 999 }, XLM, balanced());
      }),
      FOREIGN_KEY,
      /ledger_postings_entry_fk/,
    );
  });
});

describe("worked example (ledger-and-reconciliation.md §3)", () => {
  it("produces the documented balances, now and as of an earlier ledger", async () => {
    // Tenant B starts empty, so the balances are only this example's.
    const { vault, customer: alice, suspense, outflow } = accountsB;
    const bob = customerRow(B);
    const bobAccount = newUuid();
    await app.tenantTx(B, (tx) => tx.insert(customers).values(bob));
    await system.systemTx((tx) =>
      tx.insert(ledgerAccounts).values({
        id: bobAccount,
        ...B,
        assetId: XLM,
        type: "customer_liability",
        customerId: bob.id,
        normalBalance: "credit",
      }),
    );
    const user = { actorType: "user", actorId: newUuid(), reason: "ops review" } as const;
    const steps: [Partial<typeof journalEntries.$inferInsert>, string, string, bigint][] = [
      [{ type: "deposit_credit", ledgerSeq: 1 }, vault, alice, 100n],
      [{ type: "deposit_suspense", ledgerSeq: 2 }, vault, suspense, 50n],
      [{ type: "outflow_detected", sourceType: "outflow", ledgerSeq: 3 }, outflow, vault, 30n],
      [{ type: "manual_attribution", ledgerSeq: 4, ...user }, suspense, bobAccount, 50n],
      [{ type: "outflow_classification", sourceType: "outflow", ledgerSeq: 5, ...user }, alice, outflow, 30n],
    ];
    for (const [entry, debit, credit, amount] of steps) {
      await post(entryRow(B, entry), [
        [debit, amount],
        [credit, -amount],
      ]);
    }
    // Read through the API role: balances work under row-level security.
    await app.tenantTx(B, async (tx) => {
      // One query at a time: a transaction is one connection (pg 9 refuses overlapping queries).
      const balances = async (ledger?: number) => {
        const totals: bigint[] = [];
        for (const id of [vault, alice, bobAccount, suspense, outflow]) totals.push(await sumOf(tx, id, ledger));
        return totals;
      };
      expect(await balances()).toEqual([120n, -70n, -50n, 0n, 0n]);
      expect(await balances(3)).toEqual([120n, -100n, 0n, -50n, 30n]);
    });
  });
});

describe("tenant isolation and privileges", () => {
  it("each tenant reads only its own ledger", async () => {
    for (const tenant of [A, B]) {
      for (const table of [ledgerAccounts, journalEntries, ledgerPostings]) {
        const rows = await app.tenantTx(tenant, (tx) => tx.select({ orgId: table.orgId }).from(table));
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.every((row) => row.orgId === tenant.orgId)).toBe(true);
      }
    }
  });

  it("the API cannot write to the ledger", async () => {
    await expectPgError(
      app.tenantTx(A, (tx) => tx.insert(journalEntries).values(entryRow(A))),
      DENIED,
      /permission denied for table journal_entries/,
    );
  });
});
