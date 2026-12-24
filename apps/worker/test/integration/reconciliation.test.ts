// The worker's reconciliation job (P8-T02) on a fake chain and a real PostgreSQL. The chain serves
// both sides, as a real RPC does: events go through the production ingest, decoder and processor
// into the ledger, and balances through the production reader. So when the RPC silently leaves an
// outflow out of its events, only the balance shows it, and the job must find it.
import { newUuid, toPublicId } from "@centrava/core";
import {
  createSystemDatabase,
  ensureLiveStream,
  insertReconciliationRun,
  processPendingEvents,
  readStreamPosition,
  runMigrations,
  type SystemDatabase,
  storePage,
  type TenantPrincipal,
} from "@centrava/db";
import { closePool, startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import { CURRENT_DECODER_VERSION, decodeEvent } from "@centrava/stellar";
import { FakeBalanceReader, FakeChain, FakeChainSource, fakeTransferEvent } from "@centrava/stellar/testing";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type ReconciliationEvent, ReconciliationLoop } from "../../src/reconciliation/reconciliation-loop.js";
import {
  ReconciliationRunner,
  type ReconciliationRunnerOptions,
  type RunReport,
} from "../../src/reconciliation/reconciliation-runner.js";

const NETWORK = "stellar:local" as const;
const contract = () => StrKey.encodeContract(Keypair.random().rawPublicKey());
const account = () => Keypair.random().publicKey();
const USDC = { id: newUuid(), contractId: contract(), issuer: account() };

let database: TestDatabase;
let system: SystemDatabase;
let admin: pg.Pool;
let stream: { id: string; network: typeof NETWORK; networkEpoch: number };
let chain: FakeChain;
let tenant: TenantPrincipal;
let vault: { id: string; address: string };

const never = new AbortController().signal;

/** Reads the chain's new events into the ledger, as the indexer does. */
async function index(): Promise<void> {
  const source = new FakeChainSource(chain);
  const position = await readStreamPosition(system, stream.id);
  const cursor = position?.cursor ?? null;
  const query = { filters: [{ type: "contract", contractIds: [USDC.contractId] }], limit: 1_000 } as const;
  const page = await source.fetchEvents(cursor === null ? { ...query, startLedger: start } : { ...query, cursor });
  const stored = await storePage(system, stream, cursor, {
    cursor: page.cursor,
    cursorLedger: page.nextLedger - 1,
    events: page.events,
  });
  expect(stored.status).toBe("stored");
  await processPendingEvents(
    system,
    stream,
    { version: CURRENT_DECODER_VERSION, decode: (raw) => decodeEvent(raw) },
    { maxEvents: 1_000 },
  );
}

/** A transfer in a new ledger. */
function transfer(from: string, to: string, amount: bigint) {
  chain.closeLedgers();
  const event = fakeTransferEvent({ ledger: chain.latestLedger, contractId: USDC.contractId, from, to, amount });
  chain.addEvents(event);
  return event;
}

const requestRun = (scope = {}) =>
  system.systemTx((tx) => insertReconciliationRun(tx, tenant, { scope, requestedBy: { type: "system" } }));

function runner(overrides: Partial<ReconciliationRunnerOptions> = {}) {
  return new ReconciliationRunner({
    database: system,
    network: NETWORK,
    reader: new FakeBalanceReader(chain),
    catchUpPollMs: 20,
    ...overrides,
  });
}

async function runRow(id: string) {
  const { rows } = await admin.query(
    "select status, status_reason, snapshot_ledger, attempts, lease_expires_at from reconciliation_runs where id = $1",
    [id],
  );
  return rows[0];
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  admin = new pg.Pool({ connectionString: database.urls.superuser, max: 2 });
  system = createSystemDatabase({ url: database.urls.system, applicationName: "test-worker", max: 5 });
  await admin.query(
    `insert into assets (id, network, contract_id, kind, code, issuer, decimals, display_symbol, display_name, verified)
     values ($1, $2, $3, 'sac_classic', 'USDC', $4, 7, 'USDC', 'USDC', true)`,
    [USDC.id, NETWORK, USDC.contractId, USDC.issuer],
  );
});

afterAll(async () => {
  await system?.close();
  await closePool(admin);
  await database?.stop();
});

// Each test: a new chain and a new business with one watched vault, on a stream of its own.
// Each chain starts after the previous one: event IDs come from the ledger and are unique.
let group = 0;
let start = 0;
beforeEach(async () => {
  start += 1_000;
  chain = new FakeChain({ latestLedger: start });
  tenant = { orgId: newUuid(), environment: "testnet" };
  vault = { id: newUuid(), address: contract() };
  const created = await system.systemTx((tx) =>
    ensureLiveStream(tx, { network: NETWORK, networkEpoch: 1, destinationGroup: group++ }),
  );
  stream = { id: created.id, network: NETWORK, networkEpoch: 1 };
  await admin.query("insert into organizations (id, name, slug) values ($1, 'Acme', $2)", [
    tenant.orgId,
    `acme-${tenant.orgId}`,
  ]);
  await admin.query(
    `insert into destinations (id, org_id, environment, network, kind, address, label, watch_from_ledger)
     values ($1, $2, 'testnet', $3, 'vault_contract', $4, 'Main vault', $5)`,
    [vault.id, tenant.orgId, NETWORK, vault.address, start],
  );
  await admin.query(
    `insert into destination_assets (org_id, environment, destination_id, asset_id, network)
     values ($1, 'testnet', $2, $3, $4)`,
    [tenant.orgId, vault.id, USDC.id, NETWORK],
  );
  await admin.query(
    `insert into stream_watches (id, network, network_epoch, stream_id, destination_id, address, watch_from_ledger, status)
     values ($1, $2, 1, $3, $4, $5, $6, 'watching')`,
    [newUuid(), NETWORK, stream.id, vault.id, vault.address, start],
  );
});

describe("the reconciliation job", () => {
  it("matches while every event was indexed", async () => {
    transfer(account(), vault.address, 900n);
    transfer(vault.address, account(), 300n);
    await index();
    const id = await requestRun();
    expect(await runner().runNext(never)).toMatchObject({
      run: id,
      attempt: 1,
      outcome: "matched",
      items: 1,
      snapshotLedger: chain.latestLedger,
    });
    expect(await runner().runNext(never)).toBeNull();
  });

  it("finds an outflow the RPC never reported, with the exact difference", async () => {
    transfer(account(), vault.address, 1_000_000_000n);
    const theft = transfer(vault.address, account(), 125_000_001n);
    chain.hideEvents(theft.eventId);
    transfer(account(), vault.address, 7n);
    await index();
    const { rows: outflows } = await admin.query("select 1 from outflows where org_id = $1", [tenant.orgId]);
    expect(outflows).toEqual([]); // nothing in Centrava's own records shows it

    const id = await requestRun();
    expect(await runner().runNext(never)).toMatchObject({ outcome: "discrepancy", items: 1, discrepancies: 1 });
    const { rows } = await admin.query(
      `select i.onchain_balance::text as onchain, i.ledger_vault_balance::text as ledger, i.diff::text as diff,
              e.severity, e.status, e.subject_id, e.details
         from reconciliation_items i join exceptions e on e.id = i.exception_id where i.run_id = $1`,
      [id],
    );
    expect(rows).toEqual([
      {
        onchain: "875000006",
        ledger: "1000000007",
        diff: "-125000001",
        severity: "critical",
        status: "open",
        subject_id: vault.id,
        details: expect.objectContaining({ run: toPublicId("rec", id), difference: "-125000001" }),
      },
    ]);
  });

  it("waits for an indexer that is behind, instead of reporting a false discrepancy", async () => {
    transfer(account(), vault.address, 50n);
    await index();
    transfer(account(), vault.address, 5n); // on the chain, not indexed yet
    const id = await requestRun();
    const running = runner().runNext(never);
    await vi.waitFor(() => expect(chain.calls.some((call) => call.method === "simulateTransaction")).toBe(true));
    await new Promise((done) => setTimeout(done, 100));
    expect(await runRow(id)).toMatchObject({ status: "running" });
    await index();
    expect(await running).toMatchObject({ outcome: "matched" });
  });

  it("ends as incomplete when the indexer does not catch up, or is halted", async () => {
    await index();
    transfer(account(), vault.address, 5n);
    const late = await requestRun();
    expect(await runner({ catchUpTimeoutMs: 60 }).runNext(never)).toMatchObject({
      outcome: "incomplete",
      reason: "indexer_behind",
    });
    expect(await runRow(late)).toMatchObject({ status: "incomplete", status_reason: "indexer_behind" });

    await admin.query("update indexer_streams set status = 'paused' where id = $1", [stream.id]);
    await requestRun();
    expect(await runner().runNext(never)).toMatchObject({ outcome: "incomplete", reason: "indexer_halted" });
  });

  it("ends as failed when a balance cannot be read: never as a balance of zero", async () => {
    transfer(account(), vault.address, 50n);
    await index();
    const id = await requestRun();
    const failing = { network: NETWORK, readBalance: () => Promise.reject(new Error("no answer")) };
    expect(await runner({ reader: failing }).runNext(never)).toMatchObject({
      outcome: "failed",
      reason: "balance_unreadable",
    });
    expect(await runRow(id)).toMatchObject({ status: "failed", snapshot_ledger: null, lease_expires_at: null });

    // An RPC of another network answers happily about contracts that do not exist there.
    await requestRun();
    const verifyNetwork = vi.fn().mockRejectedValueOnce(new Error("wrong network")).mockResolvedValue(undefined);
    const checked = runner({ verifyNetwork });
    expect(await checked.runNext(never)).toMatchObject({ reason: "balance_unreadable" });
    await requestRun();
    await requestRun();
    expect(await checked.runNext(never)).toMatchObject({ outcome: "matched" });
    expect(await checked.runNext(never)).toMatchObject({ outcome: "matched" });
    expect(verifyNetwork).toHaveBeenCalledTimes(2);
  });

  it("ends as failed when there is nothing to check", async () => {
    await requestRun({ destinations: [newUuid()] });
    expect(await runner().runNext(never)).toMatchObject({ outcome: "failed", reason: "nothing_to_reconcile" });
  });

  it("gives the run back on shutdown, even while the RPC does not answer", async () => {
    const id = await requestRun();
    const stop = new AbortController();
    const readBalance = vi.fn(() => new Promise<never>(() => undefined));
    const running = runner({ reader: { network: NETWORK, readBalance } }).runNext(stop.signal);
    await vi.waitFor(() => expect(readBalance).toHaveBeenCalled());
    stop.abort();
    expect(await running).toMatchObject({ outcome: "released", attempt: 1 });
    await index();
    expect(await runner().runNext(never)).toMatchObject({ run: id, outcome: "matched", attempt: 2 });
  });

  it("keeps its lease while it works, and loses the run cleanly when it could not", async () => {
    await index();
    transfer(account(), vault.address, 5n);
    const id = await requestRun();
    const working = runner({ leaseMs: 300 }).runNext(never);
    await new Promise((done) => setTimeout(done, 900)); // three leases later
    expect(await runner().runNext(never)).toBeNull();

    // Another worker's claim raises `attempts`: this one notices, and records nothing.
    await admin.query(
      "update reconciliation_runs set attempts = attempts + 1, lease_expires_at = now() where id = $1",
      [id],
    );
    expect(await working).toMatchObject({ outcome: "lost", attempt: 1 });
    expect(await runRow(id)).toMatchObject({ status: "running", attempts: 2 });
    await index();
    expect(await runner().runNext(never)).toMatchObject({ run: id, outcome: "matched", attempt: 3 });
  });

  it("tries again after an unexpected error, and gives up after the last attempt", async () => {
    const id = await requestRun({ destinations: "all" }); // malformed: reading it throws
    const failing = runner({ maxAttempts: 2, retryDelayMs: -1 });
    expect(await failing.runNext(never)).toMatchObject({ outcome: "retrying", attempt: 1 });
    expect(await failing.runNext(never)).toMatchObject({ outcome: "failed", reason: "internal_error", attempt: 2 });
    expect(await runRow(id)).toMatchObject({ status: "failed", status_reason: "internal_error" });

    // A run whose workers always died is not started again without end.
    const doomed = await requestRun();
    await admin.query("update reconciliation_runs set attempts = 5 where id = $1", [doomed]);
    expect(await runner().runNext(never)).toMatchObject({ run: doomed, reason: "internal_error", attempt: 6 });
  });

  it("the loop executes waiting runs side by side and stops cleanly", async () => {
    transfer(account(), vault.address, 5n);
    await index();
    const ids = await Promise.all([requestRun(), requestRun(), requestRun()]);
    const events: ReconciliationEvent[] = [];
    const jobs = runner();
    const loop = new ReconciliationLoop({
      runNext: (signal) => jobs.runNext(signal),
      onEvent: (event) => events.push(event),
      pollIntervalMs: 20,
    });
    loop.start();
    const finished = () =>
      events.flatMap((e) => (e.type === "run" ? [e.report] : [])).filter((r: RunReport) => r.outcome === "matched");
    await vi.waitFor(() => expect(finished()).toHaveLength(3), { timeout: 10_000 });
    await loop.stop();
    expect(
      finished()
        .map((r) => r.run)
        .sort(),
    ).toEqual([...ids].sort());
  });
});
