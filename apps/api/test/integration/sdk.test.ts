// The published SDK (P9-T01) against the real API and PostgreSQL, with a real API key: what it sends is
// accepted, what comes back has the promised shape, and a lost answer never does the work twice.
import { randomBytes } from "node:crypto";
import { newUuid, toPublicId, type Uuid } from "@centrava/core";
import {
  createSystemDatabase,
  type DecodeOutcome,
  ensureLiveStream,
  processPendingEvents,
  runMigrations,
  type SystemDatabase,
  schema,
} from "@centrava/db";
import { closePool, startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import {
  AuthenticationError,
  Centrava,
  type CentravaOptions,
  ConflictError,
  ConnectionError,
  type Customer,
  formatAmount,
  InvalidRequestError,
  NotFoundError,
  PermissionError,
} from "@centrava/sdk";
import type { NestExpressApplication } from "@nestjs/platform-express";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp } from "../../src/test-support/app.js";
import { FakeChainReader } from "../../src/test-support/chain.js";
import { testApiEnv } from "../../src/test-support/env.js";
import { APP_URL, Dashboard, Outbox, type TestUser } from "./support/dashboard.js";
import { randomAccountAddress, randomContractAddress } from "./support/strkey.js";

const KEY = { network: "stellar:local", networkEpoch: 1 } as const;
const XLM = "019414c0-0000-7000-8000-0000000fa001";
const XLM_ID = toPublicId("ast", XLM as Uuid);
const XLM_CONTRACT = randomContractAddress();

let database: TestDatabase;
let admin: pg.Pool;
let app: NestExpressApplication;
let system: SystemDatabase;
let streamId: string;
let ledger = 2_000;
let chain: FakeChainReader;
let baseUrl: string;
let owner: TestUser;
let apiKey: string;
let centrava: Centrava;

async function newApiKey(user: TestUser, permissions: string[]): Promise<string> {
  const created = await request(app.getHttpServer())
    .post("/v1/api-keys")
    .set(Dashboard.headers(user))
    .send({ name: "SDK", permissions });
  expect(created.status).toBe(201);
  return created.body.secret as string;
}

const sdk = (options: Partial<CentravaOptions> = {}) => new Centrava({ apiKey, baseUrl, ...options });

/** The API does the work, but the answer to the first request never arrives. */
function losingFirstAnswer() {
  const statuses: number[] = [];
  const client = sdk({
    fetch: async (input, init) => {
      const response = await fetch(input, init);
      statuses.push(response.status);
      if (statuses.length === 1) throw new TypeError("connection reset");
      return response;
    },
  });
  return { client, statuses };
}

async function newVault() {
  const address = randomContractAddress();
  chain.deployVault(address);
  return centrava.destinations.create({ address, label: "Vault" });
}

/** Books a payment to a vault with the production processor (only the decoder is a stand-in). */
async function pay(to: string, routingId: string, amount: bigint) {
  ledger += 1;
  const row = {
    id: newUuid(),
    network: KEY.network,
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
  const outcome: DecodeOutcome = {
    status: "ok",
    event: {
      decoderVersion: 1,
      kind: "transfer",
      from: randomAccountAddress(),
      to,
      amount,
      routing: { kind: "u64", value: BigInt(routingId) },
      eventId: row.eventId,
      ledger,
      txHash: row.txHash,
      operationIndex: 0,
      contractId: XLM_CONTRACT,
    },
  };
  await processPendingEvents(system, KEY, { version: 1, decode: () => outcome }, { maxEvents: 10 });
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  admin = new pg.Pool({ connectionString: database.urls.superuser, max: 2 });
  system = createSystemDatabase({ url: database.urls.system, applicationName: "test-processor", max: 2 });
  chain = new FakeChainReader(KEY.network);
  const outbox = new Outbox();
  app = await createTestApp({
    env: testApiEnv({ DATABASE_URL_APP: database.urls.app, DATABASE_URL_AUTH: database.urls.auth, APP_URL }),
    emailSender: outbox,
    chainReader: chain,
    webhookResolver: async () => [{ address: "93.184.215.14", family: 4 }],
  });
  await app.listen(0, "127.0.0.1");
  baseUrl = await app.getUrl();
  await admin.query(
    `insert into assets (id, network, contract_id, kind, code, issuer, decimals, display_symbol, display_name, verified)
     values ($1, $2, $3, 'sac_native', 'XLM', null, 7, 'XLM', 'Stellar Lumens', true)`,
    [XLM, KEY.network, XLM_CONTRACT],
  );
  streamId = (await system.systemTx((tx) => ensureLiveStream(tx, { ...KEY, destinationGroup: 0 }))).id;
  const dashboard = new Dashboard(app, outbox, admin);
  owner = await dashboard.newUser();
  await dashboard.newOrganization(owner);
  apiKey = await newApiKey(owner, [
    ...["org:read", "destinations:read", "destinations:write", "customers:read", "customers:write"],
    ...["deposit_addresses:read", "deposit_addresses:write", "deposits:read", "outflows:read", "balances:read"],
    ...["ledger:read", "reconciliation:read", "reconciliation:run", "exceptions:read", "events:read"],
    ...["webhooks:read", "webhooks:write", "indexer:read"],
  ]);
  centrava = sdk();
});

afterAll(async () => {
  await app?.close();
  await system?.close();
  await closePool(admin);
  await database?.stop();
});

describe("the SDK against the real API", () => {
  it("goes from an API key to a deposit address", async () => {
    const me = await centrava.account.whoami();
    expect(me).toMatchObject({ environment: "testnet", actor: { type: "api_key" } });
    expect(me.lastResponse.requestId).toMatch(/^req_/);

    const vault = await newVault();
    expect((await centrava.assets.list()).data.map(({ id }) => id)).toEqual([XLM_ID]);
    const allowed = await centrava.destinations.allowAsset(vault.id, XLM_ID);
    expect(allowed.allowed_assets.map(({ id }) => id)).toEqual([XLM_ID]);

    const customer = await centrava.customers.create({ external_ref: "user_8842", metadata: { tier: "gold" } });
    const created = await centrava.depositAddresses.create({ customer: customer.id, destination: vault.id });
    expect(created.address).toMatch(/^W/);
    expect(created.lastResponse.status).toBe(201);
    // Asking again, with a new key, gives the same address.
    const again = await centrava.depositAddresses.create({ customer: customer.id, destination: vault.id });
    expect(again).toEqual(created);
    expect(again.lastResponse.status).toBe(200);

    expect((await centrava.customers.list({ external_ref: "user_8842" })).data).toEqual([customer]);
    expect((await centrava.customers.update(customer.id, { display_name: "Gold" })).display_name).toBe("Gold");
    expect((await centrava.depositAddresses.disable(created.id)).status).toBe("disabled");
  });

  it("reads credited deposits and balances with exact amounts, also above 2^53", async () => {
    const vault = await newVault();
    await centrava.destinations.allowAsset(vault.id, XLM_ID);
    const customer = await centrava.customers.create({ external_ref: "exact" });
    const address = await centrava.depositAddresses.create({ customer: customer.id, destination: vault.id });
    const amounts = [1_250_000_000n, 9_007_199_254_740_993n, 5n];
    for (const amount of amounts) await pay(vault.address, address.routing_id, amount);

    const seen: bigint[] = [];
    for await (const deposit of centrava.deposits.list({ customer: customer.id, status: "credited", limit: 2 })) {
      seen.push(BigInt(deposit.amount));
      expect(formatAmount(deposit.amount, deposit.asset.decimals)).toBe(deposit.amount_formatted);
      expect(BigInt(deposit.routing_value ?? 0)).toBe(BigInt(address.routing_id));
    }
    expect(seen).toEqual(amounts.toReversed());
    const [balance] = (await centrava.customers.balances(customer.id)).data;
    expect(JSON.stringify(balance)).toContain(`"${amounts.reduce((sum, amount) => sum + amount)}"`);
    const [credited] = (await centrava.deposits.list({ customer: customer.id, expand: ["customer"] })).data;
    expect(credited?.customer).toMatchObject({ id: customer.id, external_ref: "exact" });
    expect((await centrava.events.list({ type: "deposit.credited" })).data).toHaveLength(3);
  });

  it("every list accepts its filters", async () => {
    const created = { gte: new Date("2020-01-01T00:00:00Z"), lt: new Date("2020-02-01T00:00:00Z") };
    const ledger = { gte: 1, lt: 2_000_000_000 };
    const customer = await centrava.customers.create({ external_ref: newUuid() });
    const lists = await Promise.all([
      centrava.deposits.list({
        limit: 1,
        status: "credited",
        customer: customer.id,
        created,
        ledger,
        expand: ["customer"],
      }),
      centrava.outflows.list({ limit: 1, kind: "transfer", created, ledger, expand: ["journal_entry"] }),
      centrava.ledger.listEntries({ limit: 1, type: "deposit_credit", created, ledger }),
      centrava.reconciliationRuns.list({ status: ["matched", "discrepancy"], started: created }),
      centrava.exceptions.list({ status: ["open"], severity: "critical", opened: created, expand: ["trail"] }),
      centrava.webhookDeliveries.list({ status: ["dead", "failed"], created }),
    ]);
    for (const { data, has_more } of lists) expect({ data, has_more }).toEqual({ data: [], has_more: false });
    expect((await centrava.events.list({ type: "deposit.credited", created })).data).toEqual([]);
    expect((await centrava.deposits.totals({ created })).data).toEqual([]);
    expect((await centrava.customers.balances(customer.id, { as_of_ledger: 1_000 })).data).toEqual([]);
    expect((await centrava.ledger.balances()).object).toBe("list");
    expect((await centrava.account.indexerStatus()).object).toBe("indexer_status");
    expect((await centrava.account.organization()).object).toBe("organization");
  });

  it("a loop over a list reads each record exactly once", async () => {
    const mine = new Set<string>();
    for (let i = 0; i < 7; i++) mine.add((await centrava.customers.create({ external_ref: `page-${i}` })).id);
    const seen: Customer[] = [];
    for await (const customer of centrava.customers.list({ limit: 3 })) seen.push(customer);
    expect(seen.length).toBeGreaterThan(6);
    expect(new Set(seen.map(({ id }) => id)).size).toBe(seen.length);
    expect(seen.filter(({ id }) => mine.has(id))).toHaveLength(7);
  });
});

describe("a lost answer", () => {
  it("creates one customer, not two, and returns the first answer", async () => {
    const { client, statuses } = losingFirstAnswer();
    const customer = await client.customers.create({ external_ref: "lost-answer" });
    expect(statuses).toEqual([201, 201]);
    expect(customer.lastResponse.idempotentReplayed).toBe(true);
    expect((await centrava.customers.list({ external_ref: "lost-answer" })).data).toEqual([customer]);
  });

  it("starts one reconciliation, not two", async () => {
    await newVault();
    const before = (await centrava.reconciliationRuns.list()).data.length;
    const { client } = losingFirstAnswer();
    const run = await client.reconciliationRuns.create({});
    expect(run.status).toBe("running");
    expect((await centrava.reconciliationRuns.list()).data).toHaveLength(before + 1);
  });

  it("creates one webhook endpoint, and says that the answer was lost", async () => {
    const { client, statuses } = losingFirstAnswer();
    await expect(client.webhookEndpoints.create({ url: "https://hooks.example.com/lost" })).rejects.toThrow(
      ConnectionError,
    );
    expect(statuses).toEqual([201]);
    const urls = (await centrava.webhookEndpoints.list()).data.map(({ url }) => url);
    expect(urls.filter((url) => url.endsWith("/lost"))).toHaveLength(1);
  });

  it("the caller's own key makes a call after a crash return the first result", async () => {
    const key = `signup-${newUuid()}`;
    const first = await sdk().customers.create({ external_ref: "crash" }, { idempotencyKey: key });
    const second = await sdk().customers.create({ external_ref: "crash" }, { idempotencyKey: key });
    expect(second).toEqual(first);
    await expect(sdk().customers.create({ external_ref: "other" }, { idempotencyKey: key })).rejects.toMatchObject({
      status: 422,
      code: "idempotency_key_reused",
    });
  });
});

describe("webhook endpoints", () => {
  it("are created, tested, rotated and deleted", async () => {
    const endpoint = await centrava.webhookEndpoints.create({ url: "https://hooks.example.com/centrava" });
    expect(endpoint.secret).toMatch(/^whsec_/);
    expect((await centrava.webhookEndpoints.get(endpoint.id)) as object).not.toHaveProperty("secret");
    expect((await centrava.webhookEndpoints.sendTest(endpoint.id)).type).toBe("webhook.ping");
    const rotated = await centrava.webhookEndpoints.rotateSecret(endpoint.id, { overlap_hours: 1 });
    expect(rotated.secret).not.toBe(endpoint.secret);
    const period = { created: { gte: new Date(Date.now() - 3_600_000).toISOString() } };
    expect((await centrava.webhookEndpoints.retryDeliveries(endpoint.id, period)).object).toBeTypeOf("string");
    expect((await centrava.webhookEndpoints.update(endpoint.id, { status: "disabled" })).status).toBe("disabled");
    expect((await centrava.webhookEndpoints.delete(endpoint.id)).status).toBe("archived");
  });
});

describe("errors", () => {
  it("have the right class, code and request ID", async () => {
    await expect(centrava.customers.get(`cus_${"0".repeat(26)}`)).rejects.toThrow(NotFoundError);
    await centrava.customers.create({ external_ref: "taken" });
    const taken = await centrava.customers.create({ external_ref: "taken" }).catch((error: unknown) => error);
    expect(taken).toBeInstanceOf(ConflictError);
    expect(taken).toMatchObject({ code: "external_ref_taken", requestId: expect.stringMatching(/^req_/) });
    const invalid = centrava.customers.create({ external_ref: "" });
    await expect(invalid).rejects.toThrow(InvalidRequestError);
    await expect(invalid).rejects.toThrow(/body\.external_ref/);

    const wrong = sdk({ apiKey: `ck_test_${"0".repeat(8)}_wrong` });
    await expect(wrong.account.whoami()).rejects.toThrow(AuthenticationError);
    const limited = sdk({ apiKey: await newApiKey(owner, ["org:read"]) });
    await expect(limited.customers.list()).rejects.toThrow(PermissionError);
  });
});
