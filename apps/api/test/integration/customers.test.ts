// Customers and deposit addresses against a real PostgreSQL (P5-T09): get-or-create with a required
// Idempotency-Key (a duplicate POST returns the same address, with the same status), random routing
// IDs unique under concurrency, the refusals, disabling with an audit entry, and other tenants' IDs
// as 404.
import { newUuid } from "@centrava/core";
import { runMigrations } from "@centrava/db";
import { closePool, startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import { decodeMuxedContract } from "@centrava/stellar";
import type { NestExpressApplication } from "@nestjs/platform-express";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp } from "../../src/test-support/app.js";
import { FakeChainReader } from "../../src/test-support/chain.js";
import { testApiEnv } from "../../src/test-support/env.js";
import { APP_URL, Dashboard, Outbox, type TestUser } from "./support/dashboard.js";

/** Valid contract addresses (random keys, encoded with @stellar/stellar-sdk 17.5.0). */
const VAULTS = [
  "CAXHXY4DXHFJQV7MS2QWCIK5QJGTIGLIKBM44P2RMNFMHP7UXBUOZGMT",
  "CBRJ2NIK6XJEM3C5JOKZ37WSJFXUI5BBLHUTQWAAEQOYFAZSPJ33Y7DP",
  "CDKY4LUKXAQRYDD2FAR67UFJFLNLMAA2OXT3JRJLTSX33EBH4YHV6BD2",
  "CDCH7W4FA4VXSE62AO5BAY7Y3UI2ETFQODODNMD374FPRAMAL6OAW7YB",
  "CB2V5P3ZHFHX5Q456KWZLHLC3ADGYBGCKAP77WI7O7YJI2JTEZ4TFUB6",
] as const;

let database: TestDatabase;
let admin: pg.Pool;
let app: NestExpressApplication;
let chain: FakeChainReader;
let owner: TestUser;
let viewer: TestUser;
let other: TestUser;
let vault: { id: string; address: string };
let otherVault: { id: string };

const api = () => request(app.getHttpServer());
const as = (user: TestUser) => Dashboard.headers(user);
const quoted = (key: string) => `"${key}"`;

async function registerVault(user: TestUser, address: string) {
  chain.deployVault(address);
  const response = await api().post("/v1/destinations").set(as(user)).send({ address, label: "Vault" });
  expect(response.status).toBe(201);
  return response.body as { id: string; address: string };
}

async function newCustomer(user: TestUser = owner, body: object = {}) {
  const response = await api()
    .post("/v1/customers")
    .set(as(user))
    .send({ external_ref: `user-${newUuid()}`, ...body });
  expect(response.status).toBe(201);
  return response.body as { id: string; external_ref: string };
}

function getOrCreate(user: TestUser, body: object, key: string = newUuid()) {
  return api().post("/v1/deposit-addresses").set(as(user)).set("Idempotency-Key", quoted(key)).send(body);
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  admin = new pg.Pool({ connectionString: database.urls.superuser, max: 2 });
  chain = new FakeChainReader("stellar:local");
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
  const orgA = await dashboard.newOrganization(owner);
  await dashboard.join(viewer, orgA, "viewer");
  await dashboard.newOrganization(other);
  vault = await registerVault(owner, VAULTS[0]);
  otherVault = await registerVault(other, VAULTS[1]);
});

afterAll(async () => {
  await app?.close();
  await closePool(admin);
  await database?.stop();
});

describe("customers", () => {
  it("creates, finds by external_ref, gets and updates a customer", async () => {
    const created = await api()
      .post("/v1/customers")
      .set(as(owner))
      .send({ external_ref: "user_8842", display_name: "Gold account", metadata: { tier: "gold" } });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      object: "customer",
      environment: "testnet",
      external_ref: "user_8842",
      display_name: "Gold account",
      metadata: { tier: "gold" },
      status: "active",
    });
    expect(created.body.id).toMatch(/^cus_/);

    const found = await api().get("/v1/customers?external_ref=user_8842").set(as(viewer));
    expect(found.body.data.map((c: { id: string }) => c.id)).toEqual([created.body.id]);
    expect((await api().get(`/v1/customers/${created.body.id}`).set(as(viewer))).body.external_ref).toBe("user_8842");

    const updated = await api()
      .patch(`/v1/customers/${created.body.id}`)
      .set(as(owner))
      .send({ display_name: null, metadata: { tier: "silver", region: "eu" } });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({ display_name: null, metadata: { tier: "silver", region: "eu" } });
    expect(Date.parse(updated.body.updated_at)).toBeGreaterThanOrEqual(Date.parse(created.body.updated_at));
  });

  it("refuses a second customer with the same external_ref, and bad input", async () => {
    const customer = await newCustomer();
    const again = await api().post("/v1/customers").set(as(owner)).send({ external_ref: customer.external_ref });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("external_ref_taken");

    const tooMany = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`k${i}`, "v"]));
    for (const body of [
      { external_ref: "" },
      { external_ref: " padded " },
      { external_ref: "ok", metadata: { tier: 1 } },
      { external_ref: "ok", metadata: tooMany },
      { external_ref: "ok", metadata: { "bad key": "v" } },
    ]) {
      const response = await api().post("/v1/customers").set(as(owner)).send(body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(response.body.code).toBe("validation_failed");
    }
    const changeRef = await api()
      .patch(`/v1/customers/${customer.id}`)
      .set(as(owner))
      .send({ external_ref: "new", status: "active" });
    expect(changeRef.status).toBe(400);
    expect(changeRef.body.code).toBe("unknown_parameter");
  });

  it("lets viewers read but not write, and hides other tenants' customers", async () => {
    const customer = await newCustomer();
    const denied = await api().post("/v1/customers").set(as(viewer)).send({ external_ref: "viewer-made" });
    expect(denied.status).toBe(403);
    for (const call of [
      api().get(`/v1/customers/${customer.id}`),
      api().patch(`/v1/customers/${customer.id}`).send({ status: "archived" }),
    ]) {
      const response = await call.set(as(other));
      expect(response.status).toBe(404);
      expect(response.body.code).toBe("resource_not_found");
    }
    expect((await api().get(`/v1/customers?external_ref=${customer.external_ref}`).set(as(other))).body.data).toEqual(
      [],
    );
  });
});

describe("POST /v1/deposit-addresses", () => {
  it("needs an Idempotency-Key", async () => {
    const customer = await newCustomer();
    const response = await api()
      .post("/v1/deposit-addresses")
      .set(as(owner))
      .send({ customer: customer.id, destination: vault.id });
    expect(response.status).toBe(400);
    expect(response.body.code).toBe("idempotency_key_missing");
  });

  it("creates a W… address carrying a random routing ID; retries and later calls return it", async () => {
    const customer = await newCustomer();
    const body = { customer: customer.id, destination: vault.id };
    const key = newUuid();
    const created = await getOrCreate(owner, body, key);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      object: "deposit_address",
      environment: "testnet",
      customer: customer.id,
      destination: vault.id,
      network: "stellar:local",
      strategy: "stellar.muxed_contract",
      memo: null,
      status: "active",
      instructions: { supports_classic_payments: false },
      disabled_at: null,
    });
    expect(typeof created.body.routing_id).toBe("string");
    const decoded = decodeMuxedContract(created.body.address);
    expect(decoded).toEqual({ contractId: vault.address, id: BigInt(created.body.routing_id) });

    const retried = await getOrCreate(owner, body, key);
    expect(retried.status).toBe(201);
    expect(retried.headers["idempotent-replayed"]).toBe("true");
    expect(retried.body).toEqual(created.body);

    const laterKey = newUuid();
    const later = await getOrCreate(owner, body, laterKey);
    expect(later.status).toBe(200);
    expect(later.body).toEqual(created.body);
    const laterRetry = await getOrCreate(owner, body, laterKey);
    expect(laterRetry.status).toBe(200); // the replay repeats the original status
    expect(laterRetry.headers["idempotent-replayed"]).toBe("true");
  });

  it("gives concurrent requests for one customer one address, and every customer its own routing ID", async () => {
    const customer = await newCustomer();
    const same = await Promise.all(
      Array.from({ length: 5 }, () => getOrCreate(owner, { customer: customer.id, destination: vault.id })),
    );
    expect(same.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(new Set(same.map((r) => r.body.id)).size).toBe(1);

    const customers = await Promise.all(Array.from({ length: 10 }, () => newCustomer()));
    const many = await Promise.all(customers.map((c) => getOrCreate(owner, { customer: c.id, destination: vault.id })));
    expect(many.every((r) => r.status === 201)).toBe(true);
    expect(new Set(many.map((r) => r.body.routing_id)).size).toBe(10);
    expect(new Set(many.map((r) => r.body.address)).size).toBe(10);
  });

  it("refuses archived customers, paused or archived destinations and Beta strategies", async () => {
    const archived = await newCustomer();
    await api().patch(`/v1/customers/${archived.id}`).set(as(owner)).send({ status: "archived" });
    const refusedCustomer = await getOrCreate(owner, { customer: archived.id, destination: vault.id });
    expect(refusedCustomer.status).toBe(409);
    expect(refusedCustomer.body.code).toBe("customer_archived");

    const customer = await newCustomer();
    const memo = await getOrCreate(owner, {
      customer: customer.id,
      destination: vault.id,
      strategy: "stellar.memo_id",
    });
    expect(memo.status).toBe(422);
    expect(memo.body.code).toBe("routing_strategy_unsupported");

    const paused = await registerVault(owner, VAULTS[2]);
    await api().patch(`/v1/destinations/${paused.id}`).set(as(owner)).send({ status: "allocation_paused" });
    const refusedPaused = await getOrCreate(owner, { customer: customer.id, destination: paused.id });
    expect(refusedPaused.status).toBe(409);
    expect(refusedPaused.body.code).toBe("destination_paused");

    const gone = await registerVault(owner, VAULTS[3]);
    await api().patch(`/v1/destinations/${gone.id}`).set(as(owner)).send({ status: "archived" });
    const refusedArchived = await getOrCreate(owner, { customer: customer.id, destination: gone.id });
    expect(refusedArchived.status).toBe(409);
    expect(refusedArchived.body.code).toBe("destination_archived");
  });

  it("answers 404 for another tenant's customer or destination", async () => {
    const mine = await newCustomer();
    const theirs = await newCustomer(other);
    for (const body of [
      { customer: theirs.id, destination: vault.id },
      { customer: mine.id, destination: otherVault.id },
    ]) {
      const response = await getOrCreate(owner, body);
      expect(response.status).toBe(404);
      expect(response.body.code).toBe("resource_not_found");
    }
  });
});

describe("reading and disabling deposit addresses", () => {
  it("lists by customer, gets, and hides addresses from other tenants", async () => {
    const customer = await newCustomer();
    const created = await getOrCreate(owner, { customer: customer.id, destination: vault.id });
    const list = await api().get(`/v1/deposit-addresses?customer=${customer.id}`).set(as(viewer));
    expect(list.body.data.map((a: { id: string }) => a.id)).toEqual([created.body.id]);
    expect((await api().get(`/v1/deposit-addresses/${created.body.id}`).set(as(viewer))).body).toEqual(created.body);
    for (const call of [
      api().get(`/v1/deposit-addresses/${created.body.id}`),
      api().post(`/v1/deposit-addresses/${created.body.id}/disable`),
    ]) {
      expect((await call.set(as(other))).status).toBe(404);
    }
    expect((await api().get(`/v1/deposit-addresses?customer=${customer.id}`).set(as(other))).body.data).toEqual([]);

    // Look-up by the address a payer used: exact match, only within the tenant.
    const byAddress = await api().get(`/v1/deposit-addresses?address=${created.body.address}`).set(as(viewer));
    expect(byAddress.status).toBe(200);
    expect(byAddress.body.data.map((a: { id: string }) => a.id)).toEqual([created.body.id]);
    expect((await api().get(`/v1/deposit-addresses?address=${created.body.address}`).set(as(other))).body.data).toEqual(
      [],
    );
    const lower = await api()
      .get(`/v1/deposit-addresses?address=${created.body.address.toLowerCase()}`)
      .set(as(viewer));
    expect(lower.status).toBe(400);
  });

  it("disables once with an audit entry; the next request gives a new routing ID", async () => {
    const customer = await newCustomer();
    const original = await getOrCreate(owner, { customer: customer.id, destination: vault.id });
    const disable = () => api().post(`/v1/deposit-addresses/${original.body.id}/disable`).set(as(owner));
    const disabled = await disable();
    expect(disabled.status).toBe(200);
    expect(disabled.body).toMatchObject({ status: "disabled", routing_id: original.body.routing_id });
    expect(disabled.body.disabled_at).not.toBeNull();
    expect((await disable()).status).toBe(200);

    const { rows } = await admin.query<{ actor_id: string; metadata: Record<string, unknown> }>(
      "select actor_id, metadata from audit_logs where action = 'deposit_address.disabled'",
    );
    const entries = rows.filter((row) => row.metadata["routing_id"] === original.body.routing_id);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      actor_id: owner.id,
      // Public IDs only: the audit log API shows metadata as stored.
      metadata: {
        address: original.body.address,
        customer: original.body.customer,
        destination: original.body.destination,
      },
    });

    const replacement = await getOrCreate(owner, { customer: customer.id, destination: vault.id });
    expect(replacement.status).toBe(201);
    expect(replacement.body.routing_id).not.toBe(original.body.routing_id);
  });
});
