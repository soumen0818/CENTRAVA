// Reconciliation runs over HTTP against a real PostgreSQL (P8-T03): start, follow and read them.
// Deposits come from the production processor, and runs are finished with the worker's own database
// functions, so the results and the `reconciliation.completed` snapshot are the real ones.
import { randomBytes } from "node:crypto";
import { newUuid, parsePublicId, toPublicId, type Uuid } from "@centrava/core";
import {
  assignDestinations,
  type ClaimedRun,
  claimReconciliationRun,
  completeReconciliationRun,
  createSystemDatabase,
  type DecodeOutcome,
  endReconciliationRun,
  ensureLiveStream,
  loadReconciliationTargets,
  processPendingEvents,
  runMigrations,
  type SystemDatabase,
  schema,
} from "@centrava/db";
import { closePool, startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import { ReconciliationRunSchema, ReconciliationRunWithResultsSchema } from "@centrava/schemas";
import type { NestExpressApplication } from "@nestjs/platform-express";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp } from "../../src/test-support/app.js";
import { FakeChainReader } from "../../src/test-support/chain.js";
import { testApiEnv } from "../../src/test-support/env.js";
import { APP_URL, Dashboard, Outbox, type TestUser } from "./support/dashboard.js";
import { randomAccountAddress, randomContractAddress } from "./support/strkey.js";

const NETWORK = "stellar:local" as const;
const KEY = { network: NETWORK, networkEpoch: 1 };
const LEDGER = 7_000;
const XLM = "019414c0-0000-7000-8000-0000000fd001";
const XLM_ID = toPublicId("ast", XLM as Uuid);
const XLM_CONTRACT = randomContractAddress();
const RUNS = "/v1/reconciliation-runs";

let database: TestDatabase;
let admin: pg.Pool;
let system: SystemDatabase;
let app: NestExpressApplication;
let chain: FakeChainReader;
let owner: TestUser;
let viewer: TestUser;
let other: TestUser;
let vault: { id: string; address: string };
let otherVault: { id: string; address: string };

const api = () => request(app.getHttpServer());
const as = (user: TestUser, environment?: string) => Dashboard.headers(user, environment);
const start = (user: TestUser, body: object = {}) => api().post(RUNS).set(as(user)).send(body);
const read = (user: TestUser, id: string) => api().get(`${RUNS}/${id}`).set(as(user));

async function vaultOf(user: TestUser) {
  const address = randomContractAddress();
  chain.deployVault(address);
  const created = await api().post("/v1/destinations").set(as(user)).send({ address, label: "Vault" });
  expect(created.status).toBe(201);
  expect((await api().put(`/v1/destinations/${created.body.id}/assets/${XLM_ID}`).set(as(user))).status).toBe(200);
  return created.body as { id: string; address: string };
}

async function claim(): Promise<ClaimedRun> {
  const run = await claimReconciliationRun(system, NETWORK, 60_000);
  if (run === null) throw new Error("no run is waiting");
  return run;
}

/** Does the worker's part for the oldest waiting run: every vault in it holds `balance`. */
async function finish(balance: bigint): Promise<void> {
  const run = await claim();
  const targets = await loadReconciliationTargets(system, run, NETWORK);
  const readings = targets.map((target) => ({ ...target, balance, ledger: LEDGER }));
  expect(await completeReconciliationRun(system, run, NETWORK, readings)).toMatchObject({ status: "completed" });
}

const giveUp = async () => endReconciliationRun(system, await claim(), "failed", "balance_unreadable");

async function eventObject(runId: string): Promise<unknown> {
  const { rows } = await admin.query<{ payload: { object: unknown } }>(
    "select payload from outbox_events where event_key = $1",
    [`reconciliation.completed:${parsePublicId("rec", runId)}`],
  );
  expect(rows).toHaveLength(1);
  return rows[0]?.payload.object;
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  admin = new pg.Pool({ connectionString: database.urls.superuser, max: 2 });
  system = createSystemDatabase({ url: database.urls.system, applicationName: "test-worker", max: 4 });
  chain = new FakeChainReader(NETWORK);
  const outbox = new Outbox();
  app = await createTestApp({
    env: testApiEnv({ DATABASE_URL_APP: database.urls.app, DATABASE_URL_AUTH: database.urls.auth, APP_URL }),
    emailSender: outbox,
    chainReader: chain,
  });
  const dashboard = new Dashboard(app, outbox, admin);
  owner = await dashboard.newUser();
  viewer = await dashboard.newUser();
  other = await dashboard.newUser();
  const orgId = await dashboard.newOrganization(owner);
  await dashboard.join(viewer, orgId, "viewer");
  await dashboard.newOrganization(other);
  await admin.query(
    `insert into assets (id, network, contract_id, kind, code, issuer, decimals, display_symbol, display_name, verified)
     values ($1, $2, $3, 'sac_native', 'XLM', null, 7, 'XLM', 'Stellar Lumens', true)`,
    [XLM, NETWORK, XLM_CONTRACT],
  );
  vault = await vaultOf(owner);
  otherVault = await vaultOf(other);

  // One deposit of 5 XLM to the owner's vault, without a routing ID: it goes to suspense.
  const streamId = (await system.systemTx((tx) => ensureLiveStream(tx, { ...KEY, destinationGroup: 0 }))).id;
  await assignDestinations(system, NETWORK, 1);
  await admin.query("update stream_watches set status = 'watching'");
  await admin.query("update indexer_streams set cursor = $1, cursor_ledger = $2 where id = $3", [
    `${((BigInt(LEDGER) << 32n) | 0xffff_ffffn).toString().padStart(19, "0")}-4294967295`,
    LEDGER,
    streamId,
  ]);
  const event = {
    id: newUuid(),
    network: NETWORK,
    streamId,
    eventId: `${String(LEDGER * 4096).padStart(19, "0")}-0000000000`,
    ledger: LEDGER - 1,
    ledgerClosedAt: new Date(),
    txHash: randomBytes(32).toString("hex"),
    operationIndex: 0,
    eventIndex: 0,
    contractId: XLM_CONTRACT,
    eventType: "contract" as const,
    topicsXdr: ["AAAADwAAAAh0cmFuc2Zlcg=="],
    valueXdr: "AAAACgAAAAAAAAAAAAAAAAAAAAE=",
  };
  await system.systemTx((tx) => tx.insert(schema.chainEvents).values(event));
  const decoded: DecodeOutcome = {
    status: "ok",
    event: {
      decoderVersion: 1,
      kind: "transfer",
      from: randomAccountAddress(),
      to: vault.address,
      amount: 50_000_000n,
      routing: { kind: "none" },
      eventId: event.eventId,
      ledger: event.ledger,
      txHash: event.txHash,
      operationIndex: 0,
      contractId: XLM_CONTRACT,
    },
  };
  await processPendingEvents(system, KEY, { version: 1, decode: () => decoded }, { maxEvents: 10 });
}, 120_000);

afterAll(async () => {
  await app?.close();
  await system?.close();
  await closePool(admin);
  await database?.stop();
});

describe("starting and reading a run", () => {
  it("starts as running, and shows a match once the worker has finished it", async () => {
    const created = await start(owner);
    expect(created.status).toBe(201);
    expect(ReconciliationRunSchema.parse(created.body)).toEqual({
      id: created.body.id,
      object: "reconciliation_run",
      environment: "testnet",
      status: "running",
      status_reason: null,
      scope: { destinations: null, assets: null },
      requested_by: { type: "user", id: toPublicId("usr", owner.id as Uuid) },
      snapshot_ledger: null,
      summary: { items: 0, matched: 0, discrepancies: 0, unbalanced_assets: 0 },
      started_at: expect.any(String),
      finished_at: null,
    });
    const running = await read(owner, created.body.id);
    expect(running.body).toEqual({ ...created.body, items: [], asset_checks: [] });

    await finish(50_000_000n);
    const finished = await read(owner, created.body.id);
    expect(finished.status).toBe(200);
    const run = ReconciliationRunWithResultsSchema.parse(finished.body);
    const asset = { id: XLM_ID, symbol: "XLM", contract_id: XLM_CONTRACT, decimals: 7 };
    const five = { amount: "50000000", amount_formatted: "5" };
    const zero = { amount: "0", amount_formatted: "0" };
    expect(run).toMatchObject({
      status: "matched",
      snapshot_ledger: LEDGER,
      summary: { items: 1, matched: 1, discrepancies: 0, unbalanced_assets: 0 },
      finished_at: expect.any(String),
    });
    expect(run.items).toEqual([
      {
        destination: vault.id,
        asset,
        ledger: LEDGER,
        onchain_balance: five,
        ledger_balance: five,
        difference: zero,
        suspense: five, // held for someone: positive, as in GET /v1/balances
        unclassified_outflow: zero,
        status: "matched",
        flags: [],
        exception: null,
      },
    ]);
    expect(run.asset_checks).toEqual([
      {
        asset,
        ledger: LEDGER,
        holdings: five,
        customer_liability: zero,
        suspense: five,
        unclassified_outflow: zero,
        treasury_out: zero,
        adjustments: zero,
        imbalance: zero,
        balanced: true,
        flags: [],
        exception: null,
      },
    ]);
  });

  it("shows a discrepancy with its exception, and the webhook carries the same run", async () => {
    const created = await start(owner, { destinations: [vault.id, vault.id], assets: [XLM_ID] });
    expect(created.body.scope).toEqual({ destinations: [vault.id], assets: [XLM_ID] }); // repeated IDs count once
    await finish(49_999_999n);
    const { body } = await read(owner, created.body.id);
    expect(body).toMatchObject({ status: "discrepancy", summary: { items: 1, matched: 0, discrepancies: 1 } });
    expect(body.items[0]).toMatchObject({
      difference: { amount: "-1", amount_formatted: "-0.0000001" },
      status: "discrepancy",
      exception: expect.stringMatching(/^exc_/),
    });
    const exception = await api().get(`/v1/exceptions/${body.items[0].exception}`).set(as(owner));
    expect(exception.body).toMatchObject({
      type: "reconciliation_discrepancy",
      subject: { type: "destination", id: vault.id },
      details: { run: created.body.id, difference: "-1" },
    });
    const { items: _items, asset_checks: _checks, ...withoutResults } = body;
    expect(await eventObject(created.body.id)).toEqual(withoutResults);
    // The list shows the same object as well.
    const list = await api().get(`${RUNS}?status=discrepancy`).set(as(owner));
    expect(list.body.data).toEqual([withoutResults]);
  });

  it("says why nothing was compared", async () => {
    const created = await start(owner);
    await giveUp();
    const { body } = await read(owner, created.body.id);
    expect(body).toMatchObject({
      status: "failed",
      status_reason: "balance_unreadable",
      snapshot_ledger: null,
      items: [],
      asset_checks: [],
    });
  });

  it("records who started it in the audit log", async () => {
    const created = await start(owner, { destinations: [vault.id] });
    await giveUp();
    const { rows } = await admin.query(
      "select actor_id, target_type, metadata from audit_logs where action = 'reconciliation.run_started' and target_id = $1",
      [parsePublicId("rec", created.body.id)],
    );
    expect(rows).toEqual([
      {
        actor_id: owner.id,
        target_type: "reconciliation_run",
        metadata: { destinations: [vault.id], assets: null },
      },
    ]);
  });

  it("can be started with an API key, which the run names", async () => {
    const key = await api()
      .post("/v1/api-keys")
      .set(as(owner))
      .send({ name: "Reconciler", permissions: ["reconciliation:run", "reconciliation:read"] });
    expect(key.status).toBe(201);
    const auth = { Authorization: `Bearer ${key.body.secret}` };
    const created = await api().post(RUNS).set(auth).send({});
    expect(created.status).toBe(201);
    expect(created.body.requested_by).toEqual({ type: "api_key", id: key.body.id });
    await giveUp();
    expect((await api().get(`${RUNS}/${created.body.id}`).set(auth)).status).toBe(200);
  });

  it("starts one run for a repeated Idempotency-Key", async () => {
    const headers = { ...as(owner), "Idempotency-Key": `"${newUuid()}"` };
    const first = await api().post(RUNS).set(headers).send({});
    const second = await api().post(RUNS).set(headers).send({});
    expect(second.status).toBe(201);
    expect(second.body).toEqual(first.body);
    await giveUp();
    expect(await claimReconciliationRun(system, NETWORK, 60_000)).toBeNull();
  });
});

describe("refusals", () => {
  it("lets a viewer read runs but not start one", async () => {
    const refused = await start(viewer);
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe("permission_denied");
    expect((await api().get(RUNS).set(as(viewer))).status).toBe(200);
  });

  it("answers 404 for destinations, assets and runs that are not the caller's", async () => {
    for (const body of [
      { destinations: [vault.id, otherVault.id] },
      { destinations: [toPublicId("dst", newUuid())] },
      { assets: [toPublicId("ast", newUuid())] },
    ]) {
      const response = await start(owner, body);
      expect(response.status).toBe(404);
      expect(response.body.code).toBe("resource_not_found");
    }
    const mine = (await api().get(`${RUNS}?limit=1`).set(as(owner))).body.data[0].id;
    expect((await read(other, mine)).status).toBe(404);
    expect((await api().get(RUNS).set(as(other))).body.data).toEqual([]);
    expect(await claimReconciliationRun(system, NETWORK, 60_000)).toBeNull(); // no refused request left a run
  });

  it("validates the scope", async () => {
    for (const body of [
      { destinations: [] },
      { destinations: ["cus_01jfzq3v8se6fa5gq2k1v0m3xd"] },
      { destinations: Array.from({ length: 101 }, () => vault.id) },
    ]) {
      expect((await start(owner, body)).body.code).toBe("validation_failed");
    }
    expect((await start(owner, { destination: vault.id })).body.code).toBe("unknown_parameter");
  });

  it("allows five runs in progress, also when requests arrive together; others are not affected", async () => {
    const responses = await Promise.all(Array.from({ length: 8 }, () => start(owner)));
    expect(responses.map((r) => r.status).sort()).toEqual([201, 201, 201, 201, 201, 409, 409, 409]);
    expect(responses.find((r) => r.status === 409)?.body.code).toBe("reconciliation_limit_reached");
    expect((await start(other)).status).toBe(201);
    await giveUp();
    expect((await start(owner)).status).toBe(201); // one finished: there is room again
    for (let i = 0; i < 6; i++) await giveUp();
    expect(await claimReconciliationRun(system, NETWORK, 60_000)).toBeNull();
  });
});

describe("the list", () => {
  it("is newest first, in pages, and filters by status and start time", async () => {
    const all = (await api().get(`${RUNS}?limit=100`).set(as(owner))).body.data as { id: string; status: string }[];
    expect(all.length).toBeGreaterThan(5);
    expect(all.map((run) => run.id)).toEqual(
      all
        .map((run) => run.id)
        .sort()
        .reverse(),
    );

    const first = await api().get(`${RUNS}?limit=2`).set(as(owner));
    expect(first.body).toMatchObject({ has_more: true, next_cursor: all[1]?.id });
    const second = await api().get(`${RUNS}?limit=2&starting_after=${first.body.next_cursor}`).set(as(owner));
    expect(second.body.data.map((run: { id: string }) => run.id)).toEqual([all[2]?.id, all[3]?.id]);

    const some = await api().get(`${RUNS}?status=matched&status=discrepancy&limit=100`).set(as(owner));
    expect(some.body.data.map((run: { status: string }) => run.status)).toEqual(["discrepancy", "matched"]);
    const future = new Date(Date.now() + 60_000).toISOString();
    expect((await api().get(RUNS).query({ "started[gte]": future }).set(as(owner))).body.data).toEqual([]);
    expect((await api().get(RUNS).query({ "started[lt]": future }).set(as(owner))).body.data).not.toEqual([]);
  });
});
