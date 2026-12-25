// Deposits, outflows, balances and the ledger over HTTP against a real PostgreSQL (P5-T10). The
// rows come from the production processor (with a stand-in decoder keyed by event ID, as in the
// processor's own tests), so this also proves that each webhook snapshot equals the API object.
// Covers filters, `expand[]` and its permissions, other tenants' IDs as 404, and the plan's
// acceptance test: pages stay stable while deposits arrive.
import { randomBytes } from "node:crypto";
import { newUuid, parsePublicId, toPublicId, type Uuid } from "@centrava/core";
import {
  createSystemDatabase,
  type DecodeOutcome,
  type EventDecoder,
  ensureLiveStream,
  processPendingEvents,
  runMigrations,
  type SystemDatabase,
  schema,
  type TokenMovement,
} from "@centrava/db";
import { closePool, startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import { DepositSchema, DepositTotalListSchema, JournalEntrySchema, OutflowSchema } from "@centrava/schemas";
import { addressKind } from "@centrava/stellar";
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
const XLM = "019414c0-0000-7000-8000-0000000fa001";
const XLM_ID = toPublicId("ast", XLM as Uuid);

const contractAddress = randomContractAddress;
const accountAddress = randomAccountAddress;
const XLM_CONTRACT = contractAddress();

let database: TestDatabase;
let admin: pg.Pool;
let system: SystemDatabase;
let app: NestExpressApplication;
let chain: FakeChainReader;
let owner: TestUser;
let other: TestUser;
let streamId: string;
let ledger = 2_000;

const api = () => request(app.getHttpServer());
const as = (user: TestUser) => Dashboard.headers(user);

/** The stand-in decoder: what each stored event decodes to. */
const outcomes = new Map<string, DecodeOutcome>();
const decoder: EventDecoder = {
  version: 1,
  decode: (raw) => outcomes.get(raw.eventId) ?? { status: "skip", reason: "other_event" },
};

/** Stores a token event (not processed yet) in its own ledger and transaction. */
async function storeEvent(movement: Partial<TokenMovement>) {
  ledger += 1;
  const row = {
    id: newUuid(),
    network: NETWORK,
    streamId,
    eventId: `${String(ledger * 4096).padStart(19, "0")}-0000000000`,
    ledger,
    ledgerClosedAt: new Date("2026-12-23T10:00:00.000Z"),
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
      from: accountAddress(),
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
  const address = contractAddress();
  chain.deployVault(address);
  const created = await api().post("/v1/destinations").set(as(user)).send({ address, label: "Vault" });
  expect(created.status).toBe(201);
  expect((await api().put(`/v1/destinations/${created.body.id}/assets/${XLM_ID}`).set(as(user))).status).toBe(200);
  return created.body as { id: string; address: string };
}

async function customerOn(user: TestUser, vault: { id: string }) {
  const customer = await api()
    .post("/v1/customers")
    .set(as(user))
    .send({ external_ref: `user-${newUuid()}` });
  expect(customer.status).toBe(201);
  const address = await api()
    .post("/v1/deposit-addresses")
    .set(as(user))
    .set("Idempotency-Key", `"${newUuid()}"`)
    .send({ customer: customer.body.id, destination: vault.id });
  expect(address.status).toBe(201);
  return {
    id: customer.body.id as string,
    address: address.body.id as string,
    routingId: BigInt(address.body.routing_id),
  };
}

async function outboxObject(type: string, publicId: string): Promise<unknown> {
  const prefix = publicId.slice(0, publicId.indexOf("_")) as "dep" | "out";
  const { rows } = await admin.query<{ payload: { object: unknown } }>(
    "select payload from outbox_events where event_key = $1",
    [`${type}:${parsePublicId(prefix, publicId)}`],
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
  other = await dashboard.newUser();
  await dashboard.newOrganization(owner);
  await dashboard.newOrganization(other);
  await admin.query(
    `insert into assets (id, network, contract_id, kind, code, issuer, decimals, display_symbol, display_name, verified)
     values ($1, $2, $3, 'sac_native', 'XLM', null, 7, 'XLM', 'Stellar Lumens', true)`,
    [XLM, NETWORK, XLM_CONTRACT],
  );
  const stream = await system.systemTx((tx) => ensureLiveStream(tx, { ...KEY, destinationGroup: 0 }));
  streamId = stream.id;
});

afterAll(async () => {
  await app?.close();
  await system?.close();
  await closePool(admin);
  await database?.stop();
});

describe("test addresses", () => {
  it("are valid strkeys", () => {
    for (let i = 0; i < 50; i++) {
      expect(addressKind(contractAddress())).toBe("contract");
      expect(addressKind(accountAddress())).toBe("account");
    }
  });
});

describe("GET /v1/deposits", () => {
  it("shows credited and unmatched deposits with filters, and each equals its webhook snapshot", async () => {
    const vault = await vaultOf(owner);
    const alice = await customerOn(owner, vault);
    const credited = await storeEvent({
      to: vault.address,
      amount: 1_250_000_000n,
      routing: { kind: "u64", value: alice.routingId },
    });
    const unmatched = await storeEvent({ to: vault.address, amount: 5n, routing: { kind: "u64", value: 1n } });
    await drain();

    const list = await api().get(`/v1/deposits?destination=${vault.id}`).set(as(owner));
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject({ object: "list", has_more: false, next_cursor: null });
    const [suspended, paid] = list.body.data;
    expect(paid).toMatchObject({
      object: "deposit",
      environment: "testnet",
      status: "credited",
      attribution_status: "attributed",
      unmatched_reason: null,
      reconciliation_status: "unreconciled",
      customer: alice.id,
      deposit_address: alice.address,
      destination: vault.id,
      asset: { id: XLM_ID, symbol: "XLM", contract_id: XLM_CONTRACT, decimals: 7 },
      amount: "1250000000",
      amount_formatted: "125",
      network: NETWORK,
      transaction_hash: credited.txHash,
      ledger: credited.ledger,
      ledger_closed_at: "2026-12-23T10:00:00.000Z",
      to: vault.address,
      routing_kind: "u64",
      routing_value: alice.routingId.toString(),
    });
    expect(paid.journal_entry).toMatch(/^je_/);
    expect(paid).not.toHaveProperty("evidence");
    expect(suspended).toMatchObject({
      status: "unmatched",
      unmatched_reason: "unknown_routing_id",
      customer: null,
      deposit_address: null,
      amount: "5",
      amount_formatted: "0.0000005",
    });
    expect(DepositSchema.strict().safeParse(paid).success).toBe(true);

    // The webhook carries exactly the API object (webhooks.md §3).
    expect(await outboxObject("deposit.credited", paid.id)).toEqual(paid);
    expect(await outboxObject("deposit.unmatched", suspended.id)).toEqual(suspended);

    const ids = async (query: string) =>
      (await api().get(`/v1/deposits?destination=${vault.id}&${query}`).set(as(owner))).body.data.map(
        (d: { id: string }) => d.id,
      );
    expect(await ids("status=credited")).toEqual([paid.id]);
    expect(await ids("status=unmatched")).toEqual([suspended.id]);
    expect(await ids("status=failed")).toEqual([]);
    expect(await ids(`customer=${alice.id}`)).toEqual([paid.id]);
    expect(await ids(`deposit_address=${alice.address}`)).toEqual([paid.id]);
    expect(await ids(`asset=${XLM_ID}`)).toEqual([suspended.id, paid.id]);
    expect(await ids(`transaction_hash=${unmatched.txHash}`)).toEqual([suspended.id]);
    expect(await ids(`ledger[gte]=${unmatched.ledger}`)).toEqual([suspended.id]);
    expect(await ids(`ledger[lt]=${unmatched.ledger}`)).toEqual([paid.id]);
    expect(await ids("created[gte]=2099-01-01T00:00:00Z")).toEqual([]);
    expect(await ids("created[lt]=2099-01-01T00:00:00%2B02:00")).toEqual([suspended.id, paid.id]);
    expect(await ids("limit=1")).toEqual([suspended.id]);
    expect(await ids(`starting_after=${suspended.id}`)).toEqual([paid.id]);

    const one = await api().get(`/v1/deposits/${paid.id}`).set(as(owner));
    expect(one.status).toBe(200);
    expect(one.body).toEqual(paid);
  });

  it("totals a period per asset and status, exactly and for one organization only", async () => {
    const vault = await vaultOf(owner);
    const carol = await customerOn(owner, vault);
    // Together beyond 2^53: a float would lose the last digits.
    const big = 9_007_199_254_740_993n;
    for (const amount of [big, big]) {
      await storeEvent({ to: vault.address, amount, routing: { kind: "u64", value: carol.routingId } });
    }
    await storeEvent({ to: vault.address, amount: 7n, routing: { kind: "u64", value: 1n } });
    await drain();
    const totals = (query: string, user = owner) => api().get(`/v1/deposit-totals?${query}`).set(as(user));

    const body = (await totals(`created[gte]=2020-01-01T00:00:00Z&destination=${vault.id}`)).body;
    expect(DepositTotalListSchema.safeParse(body).success).toBe(true);
    expect(body.data).toMatchObject([
      { status: "credited", count: 2, amount: "18014398509481986", asset: { id: XLM_ID } },
      { status: "unmatched", count: 1, amount: "7" },
    ]);

    expect((await totals("created[gte]=2099-01-01T00:00:00Z")).body.data).toEqual([]);
    expect((await totals("created[gte]=2020-01-01T00:00:00Z&created[lt]=2020-01-02T00:00:00Z")).body.data).toEqual([]);
    expect((await totals(`created[gte]=2020-01-01T00:00:00Z&destination=${vault.id}`, other)).body.data).toEqual([]);

    // Split by day or hour: the same money, each part with the start of its UTC interval.
    for (const [interval, step] of [
      ["day", 86_400_000],
      ["hour", 3_600_000],
    ] as const) {
      const since = new Date(Date.now() - 86_400_000).toISOString();
      const split = (await totals(`created[gte]=${since}&destination=${vault.id}&interval=${interval}`)).body;
      expect(DepositTotalListSchema.safeParse(split).success).toBe(true);
      const credited = split.data.filter((total: { status: string }) => total.status === "credited");
      expect(credited.reduce((sum: bigint, total: { amount: string }) => sum + BigInt(total.amount), 0n)).toBe(
        2n * big,
      );
      for (const { interval_start } of split.data) expect(Date.parse(interval_start) % step).toBe(0);
    }
    expect(body.data[0].interval_start).toBeNull();
    const tooLong = await totals("created[gte]=2020-01-01T00:00:00Z&interval=day");
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.errors).toMatchObject([{ field: "query.created[gte]" }]);

    const unbounded = await totals("");
    expect(unbounded.status).toBe(400);
    expect(unbounded.body.code).toBe("validation_failed");
  });

  it("expands the customer, the journal entry and the evidence", async () => {
    const vault = await vaultOf(owner);
    const bob = await customerOn(owner, vault);
    const event = await storeEvent({ to: vault.address, amount: 42n, routing: { kind: "u64", value: bob.routingId } });
    await drain();
    const [deposit] = (await api().get(`/v1/deposits?destination=${vault.id}`).set(as(owner))).body.data;

    const expanded = await api()
      .get(`/v1/deposits/${deposit.id}?expand[]=customer&expand[]=journal_entry&expand[]=evidence`)
      .set(as(owner));
    expect(expanded.status).toBe(200);
    expect(expanded.body.customer).toMatchObject({ id: bob.id, object: "customer" });
    expect(JournalEntrySchema.strict().safeParse(expanded.body.journal_entry).success).toBe(true);
    expect(expanded.body.journal_entry).toMatchObject({
      id: deposit.journal_entry,
      object: "journal_entry",
      type: "deposit_credit",
      source: { type: "deposit", id: deposit.id },
      ledger: event.ledger,
      actor: { type: "system", id: null },
      reason: null,
      reverses: null,
      postings: [
        { account: { type: "vault_holdings", destination: vault.id, customer: null }, amount: "42" },
        { account: { type: "customer_liability", destination: null, customer: bob.id }, amount: "-42" },
      ],
    });
    expect(expanded.body.evidence).toEqual({
      chain_event: {
        id: toPublicId("cev", event.id),
        event_id: event.eventId,
        contract_id: XLM_CONTRACT,
        type: "contract",
        topics_xdr: event.topicsXdr,
        value_xdr: event.valueXdr,
        decoder_version: 1,
      },
      explorer_url: null, // a local network has no public explorer
    });

    const listed = await api().get(`/v1/deposits?destination=${vault.id}&expand[]=customer`).set(as(owner));
    expect(listed.body.data[0].customer).toMatchObject({ id: bob.id, object: "customer" });
    expect(listed.body.data[0].journal_entry).toBe(deposit.journal_entry);
  });

  it("asks for the related permission before expanding, and checks every parameter", async () => {
    const key = await api()
      .post("/v1/api-keys")
      .set(as(owner))
      .send({ name: "deposits only", permissions: ["deposits:read", "outflows:read"] });
    expect(key.status).toBe(201);
    const bearer = { Authorization: `Bearer ${key.body.secret}` };
    expect((await api().get("/v1/deposits").set(bearer)).status).toBe(200);
    expect((await api().get("/v1/deposits?expand[]=evidence").set(bearer)).status).toBe(200);
    const customer = await api().get("/v1/deposits?expand[]=customer").set(bearer);
    expect(customer.status).toBe(403);
    expect(customer.body.code).toBe("permission_denied");
    expect((await api().get("/v1/deposits?expand[]=journal_entry").set(bearer)).body.code).toBe("permission_denied");
    expect((await api().get("/v1/outflows?expand[]=journal_entry").set(bearer)).body.code).toBe("permission_denied");
    expect((await api().get("/v1/balances").set(bearer)).body.code).toBe("permission_denied");
    expect((await api().get("/v1/ledger/entries").set(bearer)).body.code).toBe("permission_denied");

    for (const query of [
      "status=pending",
      "expand[]=destination",
      "created[gte]=yesterday",
      "ledger[gte]=0",
      "limit=101",
      "customer=dst_01jfzq3v8se6fa5gq2k1v0m3xd",
      "transaction_hash=ABC",
    ]) {
      const response = await api().get(`/v1/deposits?${query}`).set(as(owner));
      expect(response.status, query).toBe(400);
      expect(response.body.code, query).toBe("validation_failed");
    }
    const unknown = await api().get("/v1/deposits?sort=amount").set(as(owner));
    expect(unknown.body.code).toBe("unknown_parameter");
  });
});

describe("GET /v1/outflows", () => {
  it("shows transfers, burns, clawbacks and internal transfers, each equal to its webhook snapshot", async () => {
    const from = await vaultOf(owner);
    const to = await vaultOf(owner);
    const receiver = accountAddress();
    await storeEvent({ from: from.address, to: receiver, amount: 30n });
    await storeEvent({ kind: "burn", from: from.address, to: null, amount: 2n });
    await storeEvent({ kind: "clawback", from: from.address, to: null, amount: 1n });
    await storeEvent({ from: from.address, to: to.address, amount: 4n });
    await drain();

    const list = await api().get(`/v1/outflows?destination=${from.id}`).set(as(owner));
    expect(list.status).toBe(200);
    expect(
      list.body.data.map((o: { kind: string; to: string | null; internal_transfer_to: string | null }) => [
        o.kind,
        o.to,
        o.internal_transfer_to,
      ]),
    ).toEqual([
      ["transfer", to.address, to.id],
      ["clawback", null, null],
      ["burn", null, null],
      ["transfer", receiver, null],
    ]);
    for (const outflow of list.body.data) {
      expect(OutflowSchema.strict().safeParse(outflow).success).toBe(true);
      expect(await outboxObject("outflow.detected", outflow.id)).toEqual(outflow);
    }
    expect(list.body.data[3]).toMatchObject({
      object: "outflow",
      environment: "testnet",
      destination: from.id,
      classification_status: "unclassified",
      amount: "30",
      from: from.address,
      reconciliation_status: "unreconciled",
    });

    const burns = await api().get(`/v1/outflows?destination=${from.id}&kind=burn`).set(as(owner));
    expect(burns.body.data.map((o: { kind: string }) => o.kind)).toEqual(["burn"]);
    expect(
      (await api().get(`/v1/outflows?destination=${from.id}&classification_status=treasury`).set(as(owner))).body.data,
    ).toEqual([]);

    const internal = await api()
      .get(`/v1/outflows/${list.body.data[0].id}?expand[]=journal_entry&expand[]=evidence`)
      .set(as(owner));
    expect(internal.body.journal_entry).toMatchObject({
      type: "internal_transfer",
      source: { type: "outflow", id: list.body.data[0].id },
      postings: [
        { account: { type: "vault_holdings", destination: to.id }, amount: "4" },
        { account: { type: "vault_holdings", destination: from.id }, amount: "-4" },
      ],
    });
    expect(internal.body.evidence.chain_event.id).toMatch(/^cev_/);
  });
});

describe("balances and the ledger", () => {
  it("sums balances from postings, per destination and per customer, as of a ledger", async () => {
    const vault = await vaultOf(owner);
    const carol = await customerOn(owner, vault);
    const first = await storeEvent({
      to: vault.address,
      amount: 100n,
      routing: { kind: "u64", value: carol.routingId },
    });
    const second = await storeEvent({ to: vault.address, amount: 50n, routing: { kind: "none" } });
    await storeEvent({ from: vault.address, to: accountAddress(), amount: 30n });
    await drain();

    const balances = await api().get(`/v1/balances?destination=${vault.id}`).set(as(owner));
    expect(balances.status).toBe(200);
    expect(balances.body).toEqual({
      object: "list",
      data: [
        {
          object: "destination_balance",
          destination: vault.id,
          asset: { id: XLM_ID, symbol: "XLM", contract_id: XLM_CONTRACT, decimals: 7 },
          holdings: { amount: "120", amount_formatted: "0.000012" },
          suspense: { amount: "50", amount_formatted: "0.000005" },
          unclassified_outflow: { amount: "30", amount_formatted: "0.000003" },
          as_of_ledger: null,
        },
      ],
    });
    const earlier = await api()
      .get(`/v1/balances?destination=${vault.id}&asset=${XLM_ID}&as_of_ledger=${second.ledger}`)
      .set(as(owner));
    expect(earlier.body.data[0]).toMatchObject({
      holdings: { amount: "150" },
      unclassified_outflow: { amount: "0" },
      as_of_ledger: second.ledger,
    });

    const customer = await api().get(`/v1/customers/${carol.id}/balances`).set(as(owner));
    expect(customer.body).toEqual({
      object: "list",
      data: [
        {
          object: "balance",
          customer: carol.id,
          asset: { id: XLM_ID, symbol: "XLM", contract_id: XLM_CONTRACT, decimals: 7 },
          amount: "100",
          amount_formatted: "0.00001",
          as_of_ledger: null,
        },
      ],
    });
    const before = await api()
      .get(`/v1/customers/${carol.id}/balances?as_of_ledger=${first.ledger - 1}`)
      .set(as(owner));
    expect(before.body.data[0]).toMatchObject({ amount: "0", as_of_ledger: first.ledger - 1 });
    const fresh = await customerOn(owner, vault);
    expect((await api().get(`/v1/customers/${fresh.id}/balances`).set(as(owner))).body.data).toEqual([]);
  });

  it("lists journal entries with postings that balance, by deposit, type and ledger", async () => {
    const vault = await vaultOf(owner);
    const dave = await customerOn(owner, vault);
    const event = await storeEvent({ to: vault.address, amount: 9n, routing: { kind: "u64", value: dave.routingId } });
    await drain();
    const [deposit] = (await api().get(`/v1/deposits?customer=${dave.id}`).set(as(owner))).body.data;

    const byDeposit = await api().get(`/v1/ledger/entries?deposit=${deposit.id}`).set(as(owner));
    expect(byDeposit.status).toBe(200);
    expect(byDeposit.body.data.map((e: { id: string }) => e.id)).toEqual([deposit.journal_entry]);
    const entry = byDeposit.body.data[0];
    expect(entry.postings.reduce((sum: bigint, p: { amount: string }) => sum + BigInt(p.amount), 0n)).toBe(0n);

    const ranged = await api()
      .get(`/v1/ledger/entries?type=deposit_credit&ledger[gte]=${event.ledger}&ledger[lt]=${event.ledger + 1}`)
      .set(as(owner));
    expect(ranged.body.data.map((e: { id: string }) => e.id)).toEqual([deposit.journal_entry]);
    const page = await api().get("/v1/ledger/entries?limit=2").set(as(owner));
    expect(page.body).toMatchObject({ has_more: true, next_cursor: page.body.data[1].id });

    const one = await api().get(`/v1/ledger/entries/${deposit.journal_entry}`).set(as(owner));
    expect(one.body).toEqual(entry);
  });
});

describe("other tenants", () => {
  it("see none of it: their IDs are 404 and their filters match nothing", async () => {
    const vault = await vaultOf(owner);
    const erin = await customerOn(owner, vault);
    await storeEvent({ to: vault.address, amount: 3n, routing: { kind: "u64", value: erin.routingId } });
    await storeEvent({ from: vault.address, to: accountAddress(), amount: 1n });
    await drain();
    const [deposit] = (await api().get(`/v1/deposits?destination=${vault.id}`).set(as(owner))).body.data;
    const [outflow] = (await api().get(`/v1/outflows?destination=${vault.id}`).set(as(owner))).body.data;

    for (const path of [
      `/v1/deposits/${deposit.id}`,
      `/v1/outflows/${outflow.id}`,
      `/v1/ledger/entries/${deposit.journal_entry}`,
      `/v1/customers/${erin.id}/balances`,
    ]) {
      const response = await api().get(path).set(as(other));
      expect(response.status, path).toBe(404);
      expect(response.body.code, path).toBe("resource_not_found");
    }
    expect((await api().get(`/v1/deposits?destination=${vault.id}`).set(as(other))).body.data).toEqual([]);
    expect((await api().get(`/v1/outflows?destination=${vault.id}`).set(as(other))).body.data).toEqual([]);
    expect((await api().get(`/v1/balances?destination=${vault.id}`).set(as(other))).body.data).toEqual([]);
    expect((await api().get(`/v1/ledger/entries?deposit=${deposit.id}`).set(as(other))).body.data).toEqual([]);
  });
});

describe("pagination", () => {
  it("never repeats or skips a deposit while new deposits arrive during the reads", async () => {
    const vault = await vaultOf(owner);
    for (let i = 0; i < 20; i++) await storeEvent({ to: vault.address, amount: BigInt(i + 1) });
    await drain();
    const existing = (await api().get(`/v1/deposits?destination=${vault.id}&limit=100`).set(as(owner))).body.data.map(
      (d: { id: string }) => d.id,
    );
    expect(existing).toHaveLength(20);

    let writing = true;
    let written = 0;
    const writer = (async () => {
      while (writing) {
        await storeEvent({ to: vault.address, amount: 1n });
        await drain();
        written++;
      }
    })();
    const seen: string[] = [];
    let cursor: string | null = null;
    try {
      do {
        const query: string = cursor === null ? "" : `&starting_after=${cursor}`;
        const page = await api().get(`/v1/deposits?destination=${vault.id}&limit=3${query}`).set(as(owner));
        expect(page.status).toBe(200);
        seen.push(...page.body.data.map((d: { id: string }) => d.id));
        cursor = page.body.next_cursor;
        expect(cursor === null).toBe(!page.body.has_more);
      } while (cursor !== null);
    } finally {
      writing = false;
      await writer;
    }

    expect(written).toBeGreaterThan(0);
    expect(new Set(seen).size).toBe(seen.length);
    expect([...seen].sort().reverse()).toEqual(seen);
    expect(seen.filter((id) => existing.includes(id))).toEqual(existing);
  });
});
