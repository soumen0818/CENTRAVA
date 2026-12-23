// Customers and deposit addresses (P5-T09) as centrava_app: one external_ref per tenant, the
// get-or-create insert under both unique keys, concurrency, disabling, and column privileges.
import { newUuid } from "@centrava/core";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  disableDepositAddress,
  findCustomer,
  insertCustomer,
  insertDepositAddress,
  listCustomers,
  listDepositAddresses,
  type NewDepositAddress,
  updateCustomer,
} from "../../src/customers.js";
import { runMigrations } from "../../src/migrate.js";
import { destinations } from "../../src/schema/index.js";
import { type AppDatabase, createAppDatabase, type TenantPrincipal } from "../../src/tenant.js";
import { destinationRow, fakeAddress } from "../factories.js";
import { DENIED, expectPgError } from "../support/errors.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";
import { insertOrganization } from "../support/tenants.js";

const A: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
const B: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };

let database: TestDatabase;
let app: AppDatabase;
let destinationId: string;
let nextRoutingId = 5_000_000_000_000_000_000n;

async function newCustomer(principal: TenantPrincipal, externalRef = `ref-${newUuid()}`) {
  const customer = await app.tenantTx(principal, (tx) =>
    insertCustomer(tx, {
      id: newUuid(),
      orgId: principal.orgId,
      environment: principal.environment,
      externalRef,
      displayName: null,
      metadata: { tier: "gold" },
    }),
  );
  if (customer === undefined) throw new Error("customer not stored");
  return customer;
}

function addressFor(customerId: string, overrides: Partial<NewDepositAddress> = {}): NewDepositAddress {
  nextRoutingId += 1n;
  return {
    id: newUuid(),
    network: "stellar:testnet",
    orgId: A.orgId,
    environment: A.environment,
    customerId,
    destinationId,
    strategy: "stellar.muxed_contract",
    routingId: nextRoutingId,
    encodedAddress: fakeAddress("W"),
    memoType: null,
    memoValue: null,
    encodingVersion: 1,
    ...overrides,
  };
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  app = createAppDatabase({ url: database.urls.app, applicationName: "test-api", max: 4 });
  await insertOrganization(database, A.orgId, "org-a");
  await insertOrganization(database, B.orgId, "org-b");
  const destination = destinationRow(A);
  destinationId = destination.id;
  await app.tenantTx(A, (tx) => tx.insert(destinations).values(destination));
});

afterAll(async () => {
  await app?.close();
  await database?.stop();
});

describe("customers", () => {
  it("keeps external_ref unique per tenant only", async () => {
    await newCustomer(A, "user-42");
    const again = await app.tenantTx(A, (tx) =>
      insertCustomer(tx, {
        id: newUuid(),
        orgId: A.orgId,
        environment: "testnet",
        externalRef: "user-42",
        displayName: null,
        metadata: {},
      }),
    );
    expect(again).toBeUndefined();
    expect(await newCustomer(B, "user-42")).toMatchObject({ externalRef: "user-42" });
  });

  it("lists newest first, filters by external_ref, and never shows another tenant's", async () => {
    const tenant: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
    await insertOrganization(database, tenant.orgId, `org-${tenant.orgId}`);
    const made = [await newCustomer(tenant), await newCustomer(tenant), await newCustomer(tenant)];
    const page = await app.tenantTx(tenant, (tx) => listCustomers(tx, { limit: 2 }));
    expect(page.customers.map((c) => c.id)).toEqual([made[2]?.id, made[1]?.id]);
    expect(page.hasMore).toBe(true);
    const byRef = await app.tenantTx(tenant, (tx) =>
      listCustomers(tx, { limit: 10, externalRef: made[0]?.externalRef }),
    );
    expect(byRef.customers.map((c) => c.id)).toEqual([made[0]?.id]);
    expect(await app.tenantTx(B, (tx) => findCustomer(tx, made[0]?.id ?? ""))).toBeUndefined();
  });

  it("updates display name, metadata and status with updated_at; external_ref never changes", async () => {
    const customer = await newCustomer(A);
    const updated = await app.tenantTx(A, (tx) =>
      updateCustomer(tx, customer.id, { displayName: "Alice", metadata: { tier: "silver" }, status: "archived" }),
    );
    expect(updated).toMatchObject({ displayName: "Alice", metadata: { tier: "silver" }, status: "archived" });
    expect(updated?.updatedAt.getTime()).toBeGreaterThanOrEqual(customer.updatedAt.getTime());
    await expectPgError(
      app.tenantTx(A, (tx) => tx.execute(sql`update customers set external_ref = 'other' where id = ${customer.id}`)),
      DENIED,
      /permission denied/,
    );
  });
});

describe("deposit addresses", () => {
  it("creates one active address per customer, destination and strategy; a second insert returns it", async () => {
    const customer = await newCustomer(A);
    const first = await app.tenantTx(A, (tx) => insertDepositAddress(tx, addressFor(customer.id)));
    expect(first.outcome).toBe("created");
    const second = await app.tenantTx(A, (tx) => insertDepositAddress(tx, addressFor(customer.id)));
    expect(second).toEqual({ outcome: "existing", address: first.outcome === "created" ? first.address : undefined });
  });

  it("reports a used routing ID, even one of a disabled address, without failing the transaction", async () => {
    const owner = await newCustomer(A);
    const used = addressFor(owner.id);
    await app.tenantTx(A, (tx) => insertDepositAddress(tx, used));
    await app.tenantTx(A, (tx) => disableDepositAddress(tx, used.id, newUuid()));
    const other = await newCustomer(A);
    const outcome = await app.tenantTx(A, async (tx) => {
      const taken = await insertDepositAddress(tx, addressFor(other.id, { routingId: used.routingId }));
      const retried = await insertDepositAddress(tx, addressFor(other.id)); // same transaction still usable
      return [taken.outcome, retried.outcome];
    });
    expect(outcome).toEqual(["routing_id_taken", "created"]);
  });

  it("gives concurrent requests for the same customer one address", async () => {
    const customer = await newCustomer(A);
    const results = await Promise.all(
      Array.from({ length: 4 }, () => app.tenantTx(A, (tx) => insertDepositAddress(tx, addressFor(customer.id)))),
    );
    expect(results.filter((r) => r.outcome === "created")).toHaveLength(1);
    const ids = new Set(results.map((r) => (r.outcome === "routing_id_taken" ? null : r.address.id)));
    expect(ids.size).toBe(1);
  });

  it("disables once, then a new address can be created; lists filter by customer", async () => {
    const customer = await newCustomer(A);
    const original = addressFor(customer.id);
    await app.tenantTx(A, (tx) => insertDepositAddress(tx, original));
    const by = newUuid();
    const disabled = await app.tenantTx(A, (tx) => disableDepositAddress(tx, original.id, by));
    expect(disabled).toMatchObject({ disabled: true, address: { status: "disabled" } });
    expect(disabled?.address.disabledAt).toBeInstanceOf(Date);
    expect(await app.tenantTx(A, (tx) => disableDepositAddress(tx, original.id, by))).toMatchObject({
      disabled: false,
    });
    const replacement = await app.tenantTx(A, (tx) => insertDepositAddress(tx, addressFor(customer.id)));
    expect(replacement.outcome).toBe("created");
    const listed = await app.tenantTx(A, (tx) => listDepositAddresses(tx, { limit: 10, customerId: customer.id }));
    expect(listed.addresses.map((a) => a.status)).toEqual(["active", "disabled"]);
    expect(await app.tenantTx(B, (tx) => disableDepositAddress(tx, original.id, by))).toBeUndefined();
  });

  it("refuses another tenant's customer or destination (tenant-safe foreign keys)", async () => {
    const theirs = await newCustomer(B);
    await expect(app.tenantTx(A, (tx) => insertDepositAddress(tx, addressFor(theirs.id)))).rejects.toThrow();
  });
});
