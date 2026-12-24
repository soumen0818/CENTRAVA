// Reconciliation runs (P8-T02, ledger-and-reconciliation.md §6) against real PostgreSQL: claims and
// their fence, what counts as "the indexer has reached it", the comparison with an injected fake
// posting, a broken identity, the marks on deposits and outflows, and tenant isolation. Deposits and
// outflows are made by the production processor; only the decoder is a stand-in.
import { newUuid, toPublicId, type Uuid } from "@centrava/core";
import { and, eq, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { ensureLiveStream } from "../../src/indexer/streams.js";
import { runMigrations } from "../../src/migrate.js";
import {
  type DecodeOutcome,
  type EventDecoder,
  processPendingEvents,
  type TokenMovement,
} from "../../src/processor/process-event.js";
import {
  type ClaimedRun,
  claimReconciliationRun,
  completeReconciliationRun,
  endReconciliationRun,
  insertReconciliationRun,
  loadReconciliationTargets,
  type ReconciliationReading,
  type ReconciliationScope,
  releaseReconciliationRun,
  renewReconciliationRun,
} from "../../src/reconciliation.js";
import * as schema from "../../src/schema/index.js";
import {
  type AppDatabase,
  createAppDatabase,
  createSystemDatabase,
  type SystemDatabase,
  type TenantPrincipal,
} from "../../src/tenant.js";
import { addressRow, chainEventRow, customerRow, destinationRow, fakeAddress } from "../factories.js";
import { entryRow, insertEntry } from "../support/ledger.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";
import { asOwner, insertOrganization } from "../support/tenants.js";

const NETWORK = "stellar:testnet" as const;
const KEY = { network: NETWORK, networkEpoch: 1 };
const LEASE_MS = 60_000;
const USDC = { id: newUuid() as Uuid, contractId: fakeAddress("C") };
const EURC = { id: newUuid() as Uuid, contractId: fakeAddress("C") };

let database: TestDatabase;
let system: SystemDatabase;
let app: AppDatabase;
let admin: pg.Client;
let streamId: string;

const outcomes = new Map<string, DecodeOutcome>();
const decoder: EventDecoder = {
  version: 1,
  decode: (raw) => outcomes.get(raw.eventId) ?? { status: "skip", reason: "other_event" },
};

// ---------------------------------------------------------------- helpers

/** A tenant of its own for each test, with a customer. */
async function newTenant() {
  const tenant: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
  await insertOrganization(database, tenant.orgId, `org-${tenant.orgId}`);
  const customer = customerRow(tenant);
  await app.tenantTx(tenant, (tx) => tx.insert(schema.customers).values(customer));
  return { tenant, customerId: customer.id };
}
type Business = Awaited<ReturnType<typeof newTenant>>;

/** A watched vault that accepts the assets, with a deposit address for the customer. */
async function newVault(business: Business, assets: readonly Uuid[] = [USDC.id]) {
  const { tenant } = business;
  const row = destinationRow(tenant, { label: "Main vault", watchFromLedger: 50 });
  const address = addressRow(tenant, business.customerId, row.id);
  await app.tenantTx(tenant, async (tx) => {
    await tx.insert(schema.destinations).values(row);
    for (const assetId of assets) {
      await tx.insert(schema.destinationAssets).values({ ...tenant, destinationId: row.id, assetId, network: NETWORK });
    }
    await tx.insert(schema.depositAddresses).values(address);
  });
  await system.systemTx((tx) =>
    tx.insert(schema.streamWatches).values({
      id: newUuid(),
      ...KEY,
      streamId,
      destinationId: row.id,
      address: row.address,
      watchFromLedger: 50,
      status: "watching",
    }),
  );
  return { id: row.id as Uuid, address: row.address, routingId: address.routingId };
}
type Vault = Awaited<ReturnType<typeof newVault>>;

/** Stores a transfer as the indexer would. Returns the ledger it happened in. */
async function storeTransfer(movement: Partial<TokenMovement>, asset = USDC): Promise<number> {
  const row = chainEventRow(streamId, { contractId: asset.contractId });
  await system.systemTx((tx) => tx.insert(schema.chainEvents).values(row));
  outcomes.set(row.eventId, {
    status: "ok",
    event: {
      decoderVersion: 1,
      kind: "transfer",
      from: fakeAddress("G"),
      to: fakeAddress("G"),
      amount: 1n,
      routing: { kind: "none" },
      ...movement,
      eventId: row.eventId,
      ledger: row.ledger,
      txHash: row.txHash,
      operationIndex: row.operationIndex,
      contractId: row.contractId,
    },
  });
  return row.ledger;
}
const process = () => processPendingEvents(system, KEY, decoder, { maxEvents: 1_000 });

async function deposit(vault: Vault, amount: bigint, asset = USDC): Promise<number> {
  const routing = { kind: "u64", value: vault.routingId } as const;
  const ledger = await storeTransfer({ to: vault.address, amount, routing }, asset);
  await process();
  return ledger;
}

async function withdraw(vault: Vault, amount: bigint): Promise<number> {
  const ledger = await storeTransfer({ from: vault.address, amount });
  await process();
  return ledger;
}

const setStream = (cursorLedger: number, status = "running") =>
  admin.query("update indexer_streams set cursor = $1, cursor_ledger = $2, status = $3 where id = $4", [
    `${((BigInt(cursorLedger) << 32n) | 0xffff_ffffn).toString().padStart(19, "0")}-4294967295`,
    cursorLedger,
    status,
    streamId,
  ]);

async function startRun(tenant: TenantPrincipal, scope?: ReconciliationScope): Promise<ClaimedRun> {
  const id = await system.systemTx((tx) =>
    insertReconciliationRun(tx, tenant, {
      requestedBy: { type: "system" },
      ...(scope === undefined ? {} : { scope }),
    }),
  );
  const run = await claimReconciliationRun(system, NETWORK, LEASE_MS);
  if (run?.id !== id) throw new Error("another test left a run behind");
  return run;
}

const reading = (vault: Vault, balance: bigint, ledger: number, asset = USDC): ReconciliationReading => ({
  destinationId: vault.id,
  address: vault.address,
  assetId: asset.id,
  contractId: asset.contractId,
  balance,
  ledger,
});

async function reconcileNow(tenant: TenantPrincipal, ...readings: ReconciliationReading[]) {
  const run = await startRun(tenant);
  return { run, completion: await completeReconciliationRun(system, run, NETWORK, readings) };
}

const runRow = (id: string) =>
  system.systemTx(async (tx) => {
    const [row] = await tx.select().from(schema.reconciliationRuns).where(eq(schema.reconciliationRuns.id, id));
    return row;
  });
const itemsOf = (runId: string) =>
  system.systemTx((tx) =>
    tx.select().from(schema.reconciliationItems).where(eq(schema.reconciliationItems.runId, runId)),
  );
const exceptionsOf = (tenant: TenantPrincipal) =>
  system.systemTx((tx) =>
    tx
      .select()
      .from(schema.exceptions)
      .where(and(eq(schema.exceptions.orgId, tenant.orgId), eq(schema.exceptions.type, "reconciliation_discrepancy"))),
  );
const eventsOf = (tenant: TenantPrincipal, type: string) =>
  system.systemTx((tx) =>
    tx
      .select()
      .from(schema.outboxEvents)
      .where(and(eq(schema.outboxEvents.orgId, tenant.orgId), eq(schema.outboxEvents.type, type))),
  );
/** The marks of a tenant's movements, in chain order. */
async function marks(table: "deposits" | "outflows", tenant: TenantPrincipal): Promise<string[]> {
  const { rows } = await admin.query<{ status: string }>(
    `select reconciliation_status as status from ${table} where org_id = $1 order by ledger_seq`,
    [tenant.orgId],
  );
  return rows.map((row) => row.status);
}

/** The injected mismatch: a balanced entry for money that never arrived. */
async function injectFakePosting(tenant: TenantPrincipal, ledger: number, amount: bigint): Promise<void> {
  await system.systemTx(async (tx) => {
    const accounts = await tx.select().from(schema.ledgerAccounts).where(eq(schema.ledgerAccounts.orgId, tenant.orgId));
    const account = (type: string) => accounts.find((a) => a.type === type)?.id as string;
    await insertEntry(tx, entryRow(tenant, { ledgerSeq: ledger }), USDC.id, [
      [account("vault_holdings"), amount],
      [account("customer_liability"), -amount],
    ]);
  });
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  system = createSystemDatabase({ url: database.urls.system, applicationName: "test-reconciliation", max: 6 });
  app = createAppDatabase({ url: database.urls.app, applicationName: "test-api", max: 2 });
  admin = new pg.Client({ connectionString: database.urls.superuser });
  await admin.connect();
  for (const [asset, code] of [
    [USDC, "USDC"],
    [EURC, "EURC"],
  ] as const) {
    await asOwner(
      database,
      `insert into assets (id, network, contract_id, kind, code, issuer, decimals, display_symbol, display_name, verified)
       values ($1, $2, $3, 'sac_classic', $4, $5, 7, $4, $4, true)`,
      [asset.id, NETWORK, asset.contractId, code, fakeAddress("G")],
    );
  }
  streamId = (await system.systemTx((tx) => ensureLiveStream(tx, { ...KEY, destinationGroup: 0 }))).id;
  await setStream(1_000_000);
});

afterAll(async () => {
  await admin?.end();
  await app?.close();
  await system?.close();
  await database?.stop();
});

afterEach(async () => {
  await setStream(1_000_000);
  const { rows } = await admin.query("select id from reconciliation_runs where status = 'running'");
  expect(rows).toEqual([]);
});

// ---------------------------------------------------------------- the comparison

describe("comparing the chain with the ledger", () => {
  it("matches, and marks everything up to the ledger as reconciled", async () => {
    const business = await newTenant();
    const vault = await newVault(business);
    await deposit(vault, 900n);
    await withdraw(vault, 250n);
    const ledger = await deposit(vault, 50n);
    const later = await deposit(vault, 7n); // after the balance was read: not part of the comparison
    expect(later).toBeGreaterThan(ledger);

    const { run, completion } = await reconcileNow(business.tenant, reading(vault, 700n, ledger));
    expect(completion).toEqual({
      status: "completed",
      result: "matched",
      items: 1,
      discrepancies: 0,
      snapshotLedger: ledger,
    });
    expect(await runRow(run.id)).toMatchObject({
      status: "matched",
      statusReason: null,
      snapshotLedger: ledger,
      leaseExpiresAt: null,
      finishedAt: expect.any(Date),
    });
    expect(await itemsOf(run.id)).toMatchObject([
      {
        destinationId: vault.id,
        assetId: USDC.id,
        snapshotLedger: ledger,
        onchainBalance: 700n,
        ledgerVaultBalance: 700n,
        unclassifiedOutflowTotal: 250n,
        diff: 0n,
        status: "matched",
        exceptionId: null,
      },
    ]);
    expect(await marks("deposits", business.tenant)).toEqual(["reconciled", "reconciled", "unreconciled"]);
    expect(await marks("outflows", business.tenant)).toEqual(["reconciled"]);
    expect(await exceptionsOf(business.tenant)).toEqual([]);

    const [event] = await eventsOf(business.tenant, "reconciliation.completed");
    expect(event?.eventKey).toBe(`reconciliation.completed:${run.id}`);
    expect(event?.payload).toMatchObject({
      object: {
        id: toPublicId("rec", run.id),
        object: "reconciliation_run",
        environment: "testnet",
        status: "matched",
        status_reason: null,
        snapshot_ledger: ledger,
        scope: { destinations: null, assets: null },
        requested_by: { type: "system", id: null },
        summary: { items: 1, matched: 1, discrepancies: 0, unbalanced_assets: 0 },
      },
    });
  });

  it("detects a fake posting with the exact difference, in one exception however often it runs", async () => {
    const business = await newTenant();
    const vault = await newVault(business);
    const first = await deposit(vault, 1_000n);
    await reconcileNow(business.tenant, reading(vault, 1_000n, first));
    const second = await deposit(vault, 500n);
    await injectFakePosting(business.tenant, second, 123_456_789_012_345_678_901n);

    const { run, completion } = await reconcileNow(business.tenant, reading(vault, 1_500n, second));
    expect(completion).toMatchObject({ status: "completed", result: "discrepancy", items: 1, discrepancies: 1 });
    const [exception] = await exceptionsOf(business.tenant);
    expect(await itemsOf(run.id)).toMatchObject([
      {
        onchainBalance: 1_500n,
        ledgerVaultBalance: 123_456_789_012_345_680_401n,
        diff: -123_456_789_012_345_678_901n,
        status: "discrepancy",
        exceptionId: exception?.id,
      },
    ]);
    expect(exception).toMatchObject({
      severity: "critical",
      status: "open",
      title: "Main vault holds a different amount of USDC than the ledger records",
      subjectType: "destination",
      subjectId: vault.id,
      details: {
        check: "chain_balance",
        run: toPublicId("rec", run.id),
        destination: toPublicId("dst", vault.id),
        onchainBalance: "1500",
        ledgerBalance: "123456789012345680401",
        difference: "-123456789012345678901",
        ledger: second,
        recordedFromLedger: 50,
      },
    });
    // The first deposit was covered by an earlier match; only the second is in question.
    expect(await marks("deposits", business.tenant)).toEqual(["reconciled", "discrepancy"]);
    expect(await eventsOf(business.tenant, "exception.opened")).toHaveLength(1);

    // The next run finds the same problem: the same exception, now with that run's numbers.
    const again = await reconcileNow(business.tenant, reading(vault, 1_500n, second + 1));
    const repeated = await exceptionsOf(business.tenant);
    expect(repeated).toHaveLength(1);
    expect(repeated[0]).toMatchObject({ id: exception?.id, details: { run: toPublicId("rec", again.run.id) } });
    expect(await eventsOf(business.tenant, "exception.opened")).toHaveLength(1);

    // Once the balance matches again, the disputed deposit is reconciled.
    await reconcileNow(business.tenant, reading(vault, 123_456_789_012_345_680_401n, second + 2));
    expect(await marks("deposits", business.tenant)).toEqual(["reconciled", "reconciled"]);
  });

  it("checks each balance at its own ledger, and reports only the pair that differs", async () => {
    const business = await newTenant();
    const [one, two] = [await newVault(business, [USDC.id, EURC.id]), await newVault(business)];
    const l1 = await deposit(one, 100n);
    const l2 = await deposit(two, 200n);
    const l3 = await deposit(one, 30n);
    const l4 = await deposit(one, 5n, EURC);

    const { run, completion } = await reconcileNow(
      business.tenant,
      reading(one, 100n, l2), // read before the 30 arrived
      reading(two, 199n, l3),
      reading(one, 5n, l4, EURC),
    );
    expect(l1).toBeLessThan(l2);
    expect(completion).toMatchObject({ result: "discrepancy", items: 3, discrepancies: 1, snapshotLedger: l4 });
    const items = await itemsOf(run.id);
    expect(items.map((i) => [i.destinationId, i.assetId, i.snapshotLedger, i.diff])).toEqual(
      expect.arrayContaining([
        [one.id, USDC.id, l2, 0n],
        [two.id, USDC.id, l3, -1n],
        [one.id, EURC.id, l4, 0n],
      ]),
    );
    expect(await marks("deposits", business.tenant)).toEqual([
      "reconciled",
      "discrepancy",
      "unreconciled", // after the ledger its vault was read at
      "reconciled",
    ]);
  });

  it("reports a ledger that does not add up, and then reconciles nothing in that asset", async () => {
    const business = await newTenant();
    const vault = await newVault(business);
    const ledger = await deposit(vault, 1_000n);
    // Only by switching the database's own checks off can one side of an entry change.
    await admin.query("begin");
    await admin.query("set local session_replication_role = replica");
    await admin.query(
      `update ledger_postings set amount = amount - 40 where account_id =
         (select id from ledger_accounts where org_id = $1 and type = 'customer_liability')`,
      [business.tenant.orgId],
    );
    await admin.query("commit");

    const { run, completion } = await reconcileNow(business.tenant, reading(vault, 1_000n, ledger));
    expect(completion).toMatchObject({ result: "discrepancy", discrepancies: 0 });
    expect(await runRow(run.id)).toMatchObject({ status: "discrepancy" });
    const [exception] = await exceptionsOf(business.tenant);
    expect(exception).toMatchObject({ details: { check: "accounting_identity", imbalance: "-40" }, subjectId: null });
    const [check] = await system.systemTx((tx) =>
      tx.select().from(schema.reconciliationAssetChecks).where(eq(schema.reconciliationAssetChecks.runId, run.id)),
    );
    expect(check).toMatchObject({ identityImbalance: -40n, identityOk: false, exceptionId: exception?.id });
    expect(await marks("deposits", business.tenant)).toEqual(["unreconciled"]);
    const [event] = await eventsOf(business.tenant, "reconciliation.completed");
    expect(event?.payload).toMatchObject({
      object: { status: "discrepancy", summary: { items: 1, matched: 1, discrepancies: 0, unbalanced_assets: 1 } },
    });
  });

  it("raises flags for old suspense and outflows without calling them a discrepancy", async () => {
    const business = await newTenant();
    const vault = await newVault(business);
    await storeTransfer({ to: vault.address, amount: 80n }); // no routing ID: unmatched
    const ledger = await withdraw(vault, 30n);
    const run = await startRun(business.tenant);
    const now = new Date("2027-01-15T00:00:00Z"); // the test's events are from 2026-12-15
    await completeReconciliationRun(system, run, NETWORK, [reading(vault, 50n, ledger)], { now });
    const [check] = await system.systemTx((tx) =>
      tx.select().from(schema.reconciliationAssetChecks).where(eq(schema.reconciliationAssetChecks.runId, run.id)),
    );
    expect(check?.sanityFlags).toEqual(["suspense_aged", "unclassified_outflow_aged"]);
    expect(await runRow(run.id)).toMatchObject({ status: "matched" });
  });

  it("never reads or changes another tenant's records", async () => {
    const [mine, other] = [await newTenant(), await newTenant()];
    const [vault, foreign] = [await newVault(mine), await newVault(other)];
    await deposit(foreign, 999n);
    const ledger = await deposit(vault, 10n);
    // Even with the other tenant's destination in the scope.
    const run = await startRun(mine.tenant, { destinations: [vault.id, foreign.id] });
    const targets = await loadReconciliationTargets(system, run, NETWORK);
    expect(targets.map((t) => t.destinationId)).toEqual([vault.id]);
    await completeReconciliationRun(system, run, NETWORK, [reading(vault, 10n, ledger)]);
    expect(await marks("deposits", other.tenant)).toEqual(["unreconciled"]);
    expect(await marks("deposits", mine.tenant)).toEqual(["reconciled"]);
  });
});

// ---------------------------------------------------------------- waiting for the indexer

describe("waiting for the indexer", () => {
  it("does not compare until the ledger is stored and its events are processed", async () => {
    const business = await newTenant();
    const vault = await newVault(business);
    await deposit(vault, 10n);
    const ledger = await storeTransfer({
      to: vault.address,
      amount: 5n,
      routing: { kind: "u64", value: vault.routingId },
    });
    const run = await startRun(business.tenant);
    const attempt = () => completeReconciliationRun(system, run, NETWORK, [reading(vault, 15n, ledger)]);

    await setStream(ledger - 1);
    expect(await attempt()).toEqual({ status: "waiting" }); // not stored up to the ledger
    await setStream(ledger);
    expect(await attempt()).toEqual({ status: "waiting" }); // stored, not processed
    await process();
    await admin.query("update stream_watches set status = 'catching_up' where destination_id = $1", [vault.id]);
    expect(await attempt()).toEqual({ status: "waiting" }); // earlier ledgers still to be read
    expect(await itemsOf(run.id)).toEqual([]);
    await admin.query("update stream_watches set status = 'watching' where destination_id = $1", [vault.id]);
    expect(await attempt()).toMatchObject({ status: "completed", result: "matched" });
  });

  it("says when the indexer is halted before the ledger, but not when it halted after it", async () => {
    const business = await newTenant();
    const vault = await newVault(business);
    const ledger = await deposit(vault, 10n);
    const run = await startRun(business.tenant);
    await setStream(ledger - 1, "paused");
    expect(await completeReconciliationRun(system, run, NETWORK, [reading(vault, 10n, ledger)])).toEqual({
      status: "halted",
    });
    await setStream(ledger, "paused");
    expect(await completeReconciliationRun(system, run, NETWORK, [reading(vault, 10n, ledger)])).toMatchObject({
      result: "matched",
    });
  });
});

// ---------------------------------------------------------------- claims

describe("claims", () => {
  it("gives a run to one worker, and only its latest claim may finish it", async () => {
    const business = await newTenant();
    const vault = await newVault(business);
    const ledger = await deposit(vault, 10n);
    const first = await startRun(business.tenant);
    expect(first.attempt).toBe(1);
    expect(await claimReconciliationRun(system, NETWORK, LEASE_MS)).toBeNull();
    expect(await renewReconciliationRun(system, first, LEASE_MS)).toBe(true);

    await admin.query("update reconciliation_runs set lease_expires_at = now() - interval '1 s' where id = $1", [
      first.id,
    ]);
    const second = await claimReconciliationRun(system, NETWORK, LEASE_MS);
    expect(second).toMatchObject({ id: first.id, attempt: 2 });
    // The first worker comes back: it can neither renew, end nor complete the run.
    expect(await renewReconciliationRun(system, first, LEASE_MS)).toBe(false);
    expect(await endReconciliationRun(system, first, "failed", "internal_error")).toBe(false);
    const readings = [reading(vault, 10n, ledger)];
    expect(await completeReconciliationRun(system, first, NETWORK, readings)).toEqual({ status: "lost" });
    expect(await itemsOf(first.id)).toEqual([]);

    await completeReconciliationRun(system, second as ClaimedRun, NETWORK, readings);
    expect(await completeReconciliationRun(system, second as ClaimedRun, NETWORK, readings)).toEqual({
      status: "lost",
    });
    expect(await eventsOf(business.tenant, "reconciliation.completed")).toHaveLength(1);
  });

  it("a released run can be claimed at once, or after a pause", async () => {
    const { tenant } = await newTenant();
    const run = await startRun(tenant);
    await releaseReconciliationRun(system, run, 60_000);
    expect(await claimReconciliationRun(system, NETWORK, LEASE_MS)).toBeNull();
    await releaseReconciliationRun(system, run, -1);
    const again = await claimReconciliationRun(system, NETWORK, LEASE_MS);
    expect(again).toMatchObject({ id: run.id, attempt: 2 });
    await endReconciliationRun(system, again as ClaimedRun, "incomplete", "indexer_behind");
  });

  it("concurrent workers never claim the same run", async () => {
    const { tenant } = await newTenant();
    await system.systemTx(async (tx) => {
      for (let i = 0; i < 4; i++) await insertReconciliationRun(tx, tenant, { requestedBy: { type: "system" } });
    });
    const claims = await Promise.all(
      Array.from({ length: 6 }, () => claimReconciliationRun(system, NETWORK, LEASE_MS)),
    );
    const runs = claims.filter((claim) => claim !== null);
    expect(new Set(runs.map((run) => run.id)).size).toBe(runs.length);
    for (;;) {
      const more = await claimReconciliationRun(system, NETWORK, LEASE_MS);
      if (more === null) break;
      runs.push(more);
    }
    expect(new Set(runs.map((run) => run.id)).size).toBe(4);
    for (const run of runs) await endReconciliationRun(system, run, "failed", "internal_error");
  });

  it("claims only runs of its network's environment", async () => {
    const { tenant } = await newTenant();
    const id = await system.systemTx((tx) =>
      insertReconciliationRun(tx, { ...tenant, environment: "mainnet" }, { requestedBy: { type: "system" } }),
    );
    expect(await claimReconciliationRun(system, NETWORK, LEASE_MS)).toBeNull();
    const run = await claimReconciliationRun(system, "stellar:mainnet", LEASE_MS);
    expect(run?.id).toBe(id);
    await endReconciliationRun(system, run as ClaimedRun, "failed", "nothing_to_reconcile");
  });

  it("a run without a result says why, and tells the tenant", async () => {
    const { tenant } = await newTenant();
    const run = await startRun(tenant);
    expect(await endReconciliationRun(system, run, "failed", "balance_unreadable")).toBe(true);
    expect(await runRow(run.id)).toMatchObject({
      status: "failed",
      statusReason: "balance_unreadable",
      snapshotLedger: null,
    });
    const [event] = await eventsOf(tenant, "reconciliation.completed");
    expect(event?.payload).toMatchObject({
      object: { status: "failed", status_reason: "balance_unreadable", summary: { items: 0 } },
    });
  });
});

describe("targets", () => {
  it("covers what a destination accepts, and what it no longer accepts but has held", async () => {
    const business = await newTenant();
    const vault = await newVault(business, [USDC.id, EURC.id]);
    const { tenant } = business;
    const targets = async (scope?: ReconciliationScope) => {
      const run = await startRun(tenant, scope);
      try {
        return (await loadReconciliationTargets(system, run, NETWORK)).map((t) => t.assetId).sort();
      } finally {
        await endReconciliationRun(system, run, "failed", "internal_error");
      }
    };
    const both = [USDC.id, EURC.id].sort();
    expect(await targets()).toEqual(both);
    await deposit(vault, 10n);
    await app.tenantTx(tenant, (tx) =>
      tx
        .update(schema.destinationAssets)
        .set({ enabled: false })
        .where(eq(schema.destinationAssets.destinationId, vault.id)),
    );
    expect(await targets()).toEqual([USDC.id]); // the ledger has an account for USDC only
    expect(await targets({ assets: [EURC.id] })).toEqual([EURC.id]);
    expect(await targets({ destinations: [] })).toEqual([]);
  });

  it("refuses a malformed scope", async () => {
    const { tenant } = await newTenant();
    const run = await startRun(tenant);
    await expect(
      loadReconciliationTargets(system, { ...run, scope: { destinations: "all" } }, NETWORK),
    ).rejects.toThrow(/not a list of IDs/);
    await endReconciliationRun(system, run, "failed", "internal_error");
  });
});

it("the API's role can request a run, but never change one or store a result", async () => {
  const { tenant } = await newTenant();
  const refused = { cause: { code: "42501" } };
  const id = await app.tenantTx(tenant, (tx) =>
    insertReconciliationRun(tx, tenant, { requestedBy: { type: "user", id: newUuid() } }),
  );
  await expect(
    app.tenantTx(tenant, (tx) => tx.execute(sql`update reconciliation_runs set attempts = 0`)),
  ).rejects.toMatchObject(refused);
  await expect(
    app.tenantTx(tenant, (tx) =>
      tx.execute(sql`insert into reconciliation_runs (id, org_id, environment, requested_by_type, status, snapshot_ledger, finished_at)
        values (${newUuid()}, ${tenant.orgId}, 'testnet', 'system', 'matched', 1, now())`),
    ),
  ).rejects.toMatchObject(refused);
  // Nor for another tenant (row-level security).
  const { tenant: foreign } = await newTenant();
  await expect(
    app.tenantTx(tenant, (tx) => insertReconciliationRun(tx, foreign, { requestedBy: { type: "system" } })),
  ).rejects.toMatchObject(refused);
  const run = await claimReconciliationRun(system, NETWORK, LEASE_MS);
  expect(run?.id).toBe(id);
  await endReconciliationRun(system, run as ClaimedRun, "failed", "internal_error");
});
