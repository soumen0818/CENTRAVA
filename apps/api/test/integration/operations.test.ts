// Exceptions, the event log and the indexer status over HTTP against a real PostgreSQL (P5-T11).
// Exceptions come from the production processor (stand-in decoder, as in movements.test.ts), so
// this also proves that the `exception.opened` and `exception.resolved` snapshots equal the API
// object. Covers the status workflow and its rules, the trail, the audit row, permissions, other
// tenants' IDs as 404, and how the indexer status reads stream state and the RPC.
import { randomBytes } from "node:crypto";
import { newUuid, parsePublicId, toPublicId, type Uuid } from "@centrava/core";
import {
  assignDestinations,
  createSystemDatabase,
  type DecodeOutcome,
  type EventDecoder,
  ensureLiveStream,
  MAX_SEPARATE_EXCEPTIONS,
  processPendingEvents,
  runMigrations,
  type SystemDatabase,
  schema,
  type TokenMovement,
} from "@centrava/db";
import { closePool, startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import { EventSchema, ExceptionSchema, IndexerStatusSchema } from "@centrava/schemas";
import type { NestExpressApplication } from "@nestjs/platform-express";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { describeIndexer } from "../../src/indexer/indexer-status.controller.js";
import { createTestApp } from "../../src/test-support/app.js";
import { FakeChainReader } from "../../src/test-support/chain.js";
import { testApiEnv } from "../../src/test-support/env.js";
import { APP_URL, Dashboard, Outbox, type TestUser } from "./support/dashboard.js";
import { randomAccountAddress, randomContractAddress } from "./support/strkey.js";

const NETWORK = "stellar:local" as const;
const KEY = { network: NETWORK, networkEpoch: 1 };
const XLM = "019414c0-0000-7000-8000-0000000fb001";
const XLM_ID = toPublicId("ast", XLM as Uuid);
const XLM_CONTRACT = randomContractAddress();

let database: TestDatabase;
let admin: pg.Pool;
let system: SystemDatabase;
let app: NestExpressApplication;
let chain: FakeChainReader;
let owner: TestUser;
let viewer: TestUser;
let other: TestUser;
let streamId: string;
let ledger = 5_000;

const api = () => request(app.getHttpServer());
const as = (user: TestUser) => Dashboard.headers(user);

const outcomes = new Map<string, DecodeOutcome>();
const decoder: EventDecoder = {
  version: 1,
  decode: (raw) => outcomes.get(raw.eventId) ?? { status: "skip", reason: "other_event" },
};

async function storeEvent(movement: Partial<TokenMovement>) {
  ledger += 1;
  const row = {
    id: newUuid(),
    network: NETWORK,
    streamId,
    eventId: `${String(ledger * 4096).padStart(19, "0")}-0000000000`,
    ledger,
    ledgerClosedAt: new Date("2026-12-24T10:00:00.000Z"),
    txHash: randomBytes(32).toString("hex"),
    operationIndex: 0,
    eventIndex: 0,
    contractId: XLM_CONTRACT,
    eventType: "contract" as const,
    topicsXdr: ["AAAADwAAAAh0cmFuc2Zlcg=="],
    valueXdr: "AAAACgAAAAAAAAAAAAAAAAAAAAE=",
  };
  await system.systemTx((tx) => tx.insert(schema.chainEvents).values(row));
  outcomes.set(row.eventId, {
    status: "ok",
    event: {
      decoderVersion: 1,
      kind: "transfer",
      from: randomAccountAddress(),
      to: null,
      amount: 10_000_000n,
      routing: { kind: "none" },
      ...movement,
      eventId: row.eventId,
      ledger: row.ledger,
      txHash: row.txHash,
      operationIndex: 0,
      contractId: row.contractId,
    },
  });
  return row;
}

const drain = () => processPendingEvents(system, KEY, decoder, { maxEvents: 1_000 });

async function vaultOf(user: TestUser) {
  const address = randomContractAddress();
  chain.deployVault(address);
  const created = await api().post("/v1/destinations").set(as(user)).send({ address, label: "Vault" });
  expect(created.status).toBe(201);
  expect((await api().put(`/v1/destinations/${created.body.id}/assets/${XLM_ID}`).set(as(user))).status).toBe(200);
  return created.body as { id: string; address: string };
}

/** A deposit to `vault` with a routing ID nobody owns: the processor opens `unmatched_deposit`. */
async function unmatchedDeposit(vault: { address: string }) {
  await storeEvent({ to: vault.address, amount: 7n, routing: { kind: "u64", value: 99_999_999_999n } });
  await drain();
}

async function outboxObject(type: string, exceptionId: string): Promise<unknown> {
  const { rows } = await admin.query<{ payload: { object: unknown } }>(
    "select payload from outbox_events where event_key = $1",
    [`${type}:${parsePublicId("exc", exceptionId)}`],
  );
  expect(rows).toHaveLength(1);
  return rows[0]?.payload.object;
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  admin = new pg.Pool({ connectionString: database.urls.superuser, max: 2 });
  system = createSystemDatabase({ url: database.urls.system, applicationName: "test-processor", max: 4 });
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
  streamId = (await system.systemTx((tx) => ensureLiveStream(tx, { ...KEY, destinationGroup: 0 }))).id;
});

afterAll(async () => {
  await app?.close();
  await system?.close();
  await closePool(admin);
  await database?.stop();
});

describe("GET /v1/exceptions", () => {
  it("lists exceptions with filters, each equal to its exception.opened snapshot, hidden from other tenants", async () => {
    const vault = await vaultOf(owner);
    await unmatchedDeposit(vault);
    await vaultOf(other).then(unmatchedDeposit);

    const list = await api().get("/v1/exceptions").set(as(owner));
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    const [exception] = list.body.data;
    expect(ExceptionSchema.parse(exception)).toEqual(exception);
    expect(exception).toMatchObject({
      object: "exception",
      environment: "testnet",
      type: "unmatched_deposit",
      severity: "warning",
      status: "open",
      subject: { type: "deposit" },
      resolved_at: null,
      resolution_note: null,
    });
    expect(exception.subject.id).toMatch(/^dep_/);
    expect(exception).not.toHaveProperty("trail");
    expect(await outboxObject("exception.opened", exception.id)).toEqual(exception);

    const deposit = await api().get(`/v1/deposits/${exception.subject.id}`).set(as(owner));
    expect(deposit.body.status).toBe("unmatched");

    for (const [query, count] of [
      ["status=open", 1],
      ["status=open&status=investigating", 1],
      ["status=resolved", 0],
      ["type=unmatched_deposit", 1],
      ["type=clawback", 0],
      ["severity=critical", 0],
      [`deposit=${exception.subject.id}`, 1],
      [`deposit=${exception.subject.id}&outflow=${toPublicId("out", newUuid())}`, 0],
      [`opened[gte]=${exception.opened_at}`, 1],
      [`opened[lt]=${exception.opened_at}`, 0],
    ] as const) {
      const filtered = await api().get(`/v1/exceptions?${query}`).set(as(owner));
      expect(filtered.status, query).toBe(200);
      expect(filtered.body.data, query).toHaveLength(count);
    }
    expect((await api().get("/v1/exceptions?status=closed").set(as(owner))).status).toBe(400);

    const theirs = (await api().get("/v1/exceptions").set(as(other))).body.data[0];
    expect((await api().get(`/v1/exceptions/${theirs.id}`).set(as(owner))).status).toBe(404);
    expect((await api().patch(`/v1/exceptions/${theirs.id}`).set(as(owner)).send({ note: "hi" })).status).toBe(404);
  });
});

describe("a flood of unmatched deposits", () => {
  it("shows one collective exception, found from its deposits and the other way round", async () => {
    const vault = await vaultOf(owner);
    const extra = 3;
    for (let i = 0; i < MAX_SEPARATE_EXCEPTIONS + extra; i++) await storeEvent({ to: vault.address, amount: 1n });
    await drain();

    const get = async (path: string, user = owner) => {
      const response = await api().get(path).set(as(user));
      expect(response.status, path).toBe(200);
      return response.body.data as { id: string; subject: { type: string; id: string }; details: object }[];
    };
    const open = await get("/v1/exceptions?type=unmatched_deposit&status=open&limit=100");
    const collective = open.filter((exception) => exception.subject.type === "destination");
    expect(collective).toHaveLength(1);
    const [flood] = collective;
    if (flood === undefined) throw new Error("no collective exception");
    expect(ExceptionSchema.parse(flood)).toEqual(flood);
    expect(flood).toMatchObject({
      subject: { type: "destination", id: vault.id },
      details: { collective: true, count: extra, destination: vault.id },
    });

    const collected = await get(`/v1/deposits?exception=${flood.id}`);
    expect(collected).toHaveLength(extra);
    for (const deposit of collected) {
      expect((await get(`/v1/exceptions?deposit=${deposit.id}`)).map((row) => row.id)).toEqual([flood.id]);
    }
    // An exception about one deposit lists that one.
    const single = open.find((exception) => exception.subject.type === "deposit");
    expect((await get(`/v1/deposits?exception=${single?.id}`)).map((row) => row.id)).toEqual([single?.subject.id]);

    // Another organization learns nothing from the IDs.
    expect(await get(`/v1/deposits?exception=${flood.id}`, other)).toEqual([]);
    expect(await get(`/v1/exceptions?deposit=${collected[0]?.id}`, other)).toEqual([]);

    // Leave a clean queue for the tests below.
    for (const { id } of await get("/v1/exceptions?status=open&limit=100")) {
      const closed = await api()
        .patch(`/v1/exceptions/${id}`)
        .set(as(owner))
        .send({ status: "dismissed", note: "dust" });
      expect(closed.status).toBe(200);
    }
  });
});

describe("PATCH /v1/exceptions/{id}", () => {
  it("moves through the workflow with a trail, an audit row and exception.resolved", async () => {
    await vaultOf(owner).then(unmatchedDeposit);
    const id = (await api().get("/v1/exceptions?status=open").set(as(owner))).body.data[0].id as string;
    const patch = (body: object, user = owner, query = "") =>
      api().patch(`/v1/exceptions/${id}${query}`).set(as(user)).send(body);

    expect((await patch({})).status).toBe(400);
    expect((await patch({ status: "resolved" })).body.code).toBe("validation_failed");
    expect((await patch({ status: "dismissed", note: "   " })).status).toBe(400);
    expect((await patch({ status: "investigating", extra: true })).status).toBe(400);
    expect((await patch({ note: "looking" }, viewer)).body.code).toBe("permission_denied");

    const investigating = await patch({ status: "investigating" });
    expect(investigating.status).toBe(200);
    expect(investigating.body).toMatchObject({ status: "investigating", resolved_at: null });
    expect((await patch({ note: "  Customer used an old memo.  " })).status).toBe(200);

    const resolved = await patch({ status: "resolved", note: "Refunded on chain." }, owner, "?expand[]=trail");
    expect(resolved.status).toBe(200);
    expect(resolved.body).toMatchObject({ status: "resolved", resolution_note: "Refunded on chain." });
    expect(resolved.body.resolved_at).not.toBeNull();
    expect(
      resolved.body.trail.map((row: { action: string; status: string | null; note: string | null }) => row),
    ).toEqual([
      expect.objectContaining({ action: "opened", status: null, actor: { type: "system", id: null } }),
      expect.objectContaining({ action: "status_changed", status: "investigating", note: null }),
      expect.objectContaining({ action: "commented", status: null, note: "Customer used an old memo." }),
      expect.objectContaining({ action: "status_changed", status: "resolved", note: "Refunded on chain." }),
    ]);
    expect(resolved.body.trail[1].actor).toEqual({ type: "user", id: toPublicId("usr", owner.id as Uuid) });

    const { trail: _trail, ...withoutTrail } = resolved.body;
    expect(await outboxObject("exception.resolved", id)).toEqual(withoutTrail);
    expect((await api().get(`/v1/exceptions/${id}`).set(as(viewer))).body).toEqual(withoutTrail);

    // Closed is final for the status, but notes are still welcome.
    const reopen = await patch({ status: "open" });
    expect(reopen.status).toBe(409);
    expect(reopen.body.code).toBe("exception_closed");
    expect((await patch({ status: "resolved", note: "again" })).status).toBe(200);
    expect((await patch({ note: "Customer confirmed." })).status).toBe(200);
    const trail = (await api().get(`/v1/exceptions/${id}?expand[]=trail`).set(as(owner))).body.trail;
    expect(trail).toHaveLength(6);

    const { rows } = await admin.query(
      "select actor_type, target_type, metadata from audit_logs where action = 'exception.status_changed' and target_id = $1 order by id",
      [parsePublicId("exc", id)],
    );
    expect(rows).toEqual([
      {
        actor_type: "user",
        target_type: "exception",
        metadata: { type: "unmatched_deposit", from: "open", to: "investigating" },
      },
      {
        actor_type: "user",
        target_type: "exception",
        metadata: { type: "unmatched_deposit", from: "investigating", to: "resolved" },
      },
    ]);
  });
});

describe("PATCH /v1/exceptions/{id} at the same moment", () => {
  it("lets one of two closers win: one 200, one 409, one exception.resolved", async () => {
    await vaultOf(owner).then(unmatchedDeposit);
    const id = (await api().get("/v1/exceptions?status=open").set(as(owner))).body.data[0].id as string;
    const close = (status: string) =>
      api()
        .patch(`/v1/exceptions/${id}`)
        .set(as(owner))
        .send({ status, note: `Closed as ${status}.` });
    const answers = await Promise.all([close("resolved"), close("dismissed")]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
    await outboxObject("exception.resolved", id); // exactly one row
  });
});

describe("GET /v1/events", () => {
  it("lists the tenant's events in the webhook envelope, with filters", async () => {
    const list = await api().get("/v1/events?limit=100").set(as(owner));
    expect(list.status).toBe(200);
    const types = list.body.data.map((event: { type: string }) => event.type);
    expect(types).toContain("exception.opened");
    expect(types).toContain("exception.resolved");
    expect(types).toContain("deposit.unmatched");
    for (const event of list.body.data) expect(EventSchema.parse(event)).toEqual(event);

    const resolved = list.body.data.find((event: { type: string }) => event.type === "exception.resolved");
    expect(resolved).toMatchObject({ object: "event", environment: "testnet", api_version: "2026-12-15" });
    expect(resolved.data.object).toMatchObject({ object: "exception", status: "resolved" });
    expect(await outboxObject("exception.resolved", resolved.data.object.id)).toEqual(resolved.data.object);

    const one = await api().get(`/v1/events/${resolved.id}`).set(as(owner));
    expect(one.body).toEqual(resolved);

    const filtered = await api().get("/v1/events?type=exception.opened&type=exception.resolved").set(as(owner));
    expect(new Set(filtered.body.data.map((event: { type: string }) => event.type))).toEqual(
      new Set(["exception.opened", "exception.resolved"]),
    );
    const range = async (bound: string) =>
      (
        await api().get(`/v1/events?${bound}=${resolved.created_at}&type=exception.resolved`).set(as(owner))
      ).body.data.map((event: { id: string }) => event.id);
    expect(await range("created[gte]")).toContain(resolved.id);
    expect(await range("created[lt]")).not.toContain(resolved.id);
    expect((await api().get("/v1/events?type=nope").set(as(owner))).status).toBe(400);

    const page = await api().get("/v1/events?limit=1").set(as(owner));
    expect(page.body.has_more).toBe(true);
    const next = await api().get(`/v1/events?limit=1&starting_after=${page.body.next_cursor}`).set(as(owner));
    expect(next.body.data[0].id).not.toBe(page.body.data[0].id);

    expect((await api().get(`/v1/events/${resolved.id}`).set(as(other))).status).toBe(404);
    expect((await api().get("/v1/events").set(as(viewer))).body.code).toBe("permission_denied");
  });
});

describe("GET /v1/indexer/status", () => {
  it("reads the watched streams and the network's latest ledger", async () => {
    const status = async () => {
      const response = await api().get("/v1/indexer/status").set(as(viewer));
      expect(response.status).toBe(200);
      expect(IndexerStatusSchema.parse(response.body)).toEqual(response.body);
      return response.body;
    };
    chain.latestLedger = ledger + 3; // read once, then cached for a few seconds
    // No stream watches a destination yet (the indexer's monitor assigns them): nothing to index.
    expect(await status()).toMatchObject({ status: "idle", latest_ledger: ledger + 3, processed_ledger: null });

    await assignDestinations(system, NETWORK, 1);
    await system.systemTx((tx) =>
      tx.update(schema.indexerStreams).set({ cursor: `cursor-${ledger}`, cursorLedger: ledger, status: "running" }),
    );
    expect(await status()).toMatchObject({
      object: "indexer_status",
      network: NETWORK,
      status: "ok",
      halt_reason: null,
      latest_ledger: ledger + 3,
      processed_ledger: ledger,
      lag_ledgers: 3,
      pending_events: 0,
    });

    await system.systemTx((tx) => tx.update(schema.indexerStreams).set({ status: "halted_gap" }));
    expect(await status()).toMatchObject({ status: "halted", halt_reason: "gap" });
  });

  it("describes every state", () => {
    const base = {
      networkEpoch: 1,
      watchedStreams: 1,
      status: "running",
      cursorLedger: 100,
      pendingEvents: 0,
      updatedAt: null,
    } as const;
    const describe = (record: Partial<Parameters<typeof describeIndexer>[1]>, latest: number | null) =>
      describeIndexer(NETWORK, { ...base, ...record }, latest);
    expect(describe({}, 160)).toMatchObject({ status: "ok", lag_ledgers: 60 });
    expect(describe({}, 161)).toMatchObject({ status: "behind", lag_ledgers: 61 });
    expect(describe({}, 90)).toMatchObject({ status: "ok", lag_ledgers: 0 });
    expect(describe({}, null)).toMatchObject({ status: "unknown", latest_ledger: null, lag_ledgers: null });
    expect(describe({ cursorLedger: null }, 160)).toMatchObject({ status: "unknown", processed_ledger: null });
    expect(describe({ status: "paused" }, 160)).toMatchObject({ status: "paused", halt_reason: null });
    expect(describe({ status: "halted_reset" }, 160)).toMatchObject({ status: "halted", halt_reason: "reset" });
    expect(describe({ status: "halted_error" }, null)).toMatchObject({ status: "halted", halt_reason: "error" });
    expect(describe({ status: null, watchedStreams: 0, cursorLedger: null }, 160)).toMatchObject({ status: "idle" });
  });
});
