// Webhook fan-out (P6-T04, webhooks.md §1) against a real PostgreSQL: every outbox event is queued
// by the trigger whoever writes it, and fanning out creates exactly one delivery per matching
// endpoint (enabled, same tenant, subscribed, existing at event time; pings only to their endpoint),
// even when several workers run at once or a delivery already exists.
import { randomBytes } from "node:crypto";
import { newUuid } from "@centrava/core";
import { eq, inArray } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { NotificationListener } from "../../src/indexer/notifications.js";
import { runMigrations } from "../../src/migrate.js";
import * as schema from "../../src/schema/index.js";
import {
  type AppDatabase,
  createAppDatabase,
  createSystemDatabase,
  type SystemDatabase,
  type TenantPrincipal,
} from "../../src/tenant.js";
import { fanOutBacklog, fanOutPendingEvents, WEBHOOK_FANOUT_CHANNEL } from "../../src/webhook-fanout.js";
import { DENIED, expectPgError } from "../support/errors.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";
import { insertOrganization } from "../support/tenants.js";

const { outboxEvents, webhookDeliveries, webhookEndpoints, webhookFanoutQueue } = schema;

const A: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
const A_MAINNET: TenantPrincipal = { orgId: A.orgId, environment: "mainnet" };
const B: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };

let database: TestDatabase;
let superuser: pg.Pool;
let app: AppDatabase;
let system: SystemDatabase;

type EndpointStatus = (typeof webhookEndpoints.$inferInsert)["status"];

async function endpoint(
  tenant: TenantPrincipal,
  options: { eventTypes?: string[]; status?: EndpointStatus } = {},
): Promise<string> {
  const id = newUuid();
  await app.tenantTx(tenant, (tx) =>
    tx.insert(webhookEndpoints).values({
      id,
      ...tenant,
      url: `https://merchant.example/hooks/${id}`,
      eventTypes: options.eventTypes ?? [],
      status: options.status ?? "enabled",
      secretCiphertext: new Uint8Array(randomBytes(60)),
      createdBy: newUuid(),
    }),
  );
  return id;
}

function eventRow(tenant: TenantPrincipal, type = "deposit.credited", endpointId?: string) {
  const id = newUuid();
  return {
    id,
    ...tenant,
    type,
    eventKey: `${type}:${id}`,
    apiVersion: "2026-12-15",
    payload: { object: { id: "dep_x" } },
    ...(endpointId === undefined ? {} : { endpointId }),
  } satisfies typeof outboxEvents.$inferInsert;
}

/** An event written by the API (centrava_app, under its tenant context). */
async function apiEvent(tenant: TenantPrincipal, type = "deposit.credited", endpointId?: string): Promise<string> {
  const row = eventRow(tenant, type, endpointId);
  await app.tenantTx(tenant, (tx) => tx.insert(outboxEvents).values(row));
  return row.id;
}

/** An event written by the processor (centrava_system, no tenant context). */
async function processorEvent(tenant: TenantPrincipal, type = "deposit.credited"): Promise<string> {
  const row = eventRow(tenant, type);
  await system.systemTx((tx) => tx.insert(outboxEvents).values(row));
  return row.id;
}

async function deliveriesOf(eventIds: string[]) {
  return system.systemTx((tx) =>
    tx
      .select({
        eventId: webhookDeliveries.eventId,
        endpointId: webhookDeliveries.endpointId,
        orgId: webhookDeliveries.orgId,
        environment: webhookDeliveries.environment,
        status: webhookDeliveries.status,
        attemptCount: webhookDeliveries.attemptCount,
        nextAttemptAt: webhookDeliveries.nextAttemptAt,
      })
      .from(webhookDeliveries)
      .where(inArray(webhookDeliveries.eventId, eventIds)),
  );
}

async function queued(): Promise<string[]> {
  const rows = await system.systemTx((tx) => tx.select({ id: webhookFanoutQueue.eventId }).from(webhookFanoutQueue));
  return rows.map((row) => row.id);
}

async function drain(batchSize?: number) {
  let events = 0;
  let deliveries = 0;
  for (;;) {
    const result = await fanOutPendingEvents(system, batchSize === undefined ? {} : { batchSize });
    events += result.events;
    deliveries += result.deliveries;
    if (result.idle) return { events, deliveries };
  }
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  superuser = new pg.Pool({ connectionString: database.urls.superuser, max: 2 });
  app = createAppDatabase({ url: database.urls.app, applicationName: "test-api" });
  system = createSystemDatabase({ url: database.urls.system, applicationName: "test-worker", max: 6 });
  await insertOrganization(database, A.orgId, "org-a");
  await insertOrganization(database, B.orgId, "org-b");
});

afterAll(async () => {
  await app?.close();
  await system?.close();
  await superuser?.end();
  await database?.stop();
});

beforeEach(async () => {
  // Each test starts with an empty queue and no live endpoints from earlier tests.
  await drain();
  await superuser.query("update webhook_endpoints set status = 'archived' where status <> 'archived'");
});

describe("the queue", () => {
  it("receives every event in its own transaction, from the API and from the processor", async () => {
    const fromApi = await apiEvent(A);
    const fromProcessor = await processorEvent(B, "outflow.detected");
    const rows = await system.systemTx((tx) =>
      tx
        .select()
        .from(webhookFanoutQueue)
        .where(inArray(webhookFanoutQueue.eventId, [fromApi, fromProcessor])),
    );
    expect(
      rows
        .map(({ eventId, orgId, environment }) => ({ eventId, orgId, environment }))
        .sort((x, y) => x.eventId.localeCompare(y.eventId)),
    ).toEqual(
      [
        { eventId: fromApi, ...A },
        { eventId: fromProcessor, ...B },
      ].sort((x, y) => x.eventId.localeCompare(y.eventId)),
    );
  });

  it("gets nothing from a transaction that rolls back", async () => {
    const row = eventRow(A);
    await expect(
      app.tenantTx(A, async (tx) => {
        await tx.insert(outboxEvents).values(row);
        throw new Error("abort");
      }),
    ).rejects.toThrow("abort");
    expect(await queued()).not.toContain(row.id);
  });

  it("is not readable or removable by the API's role", async () => {
    await expectPgError(
      app.tenantTx(A, (tx) => tx.select().from(webhookFanoutQueue)),
      DENIED,
      /permission denied/,
    );
    await expectPgError(
      app.tenantTx(A, (tx) => tx.delete(webhookFanoutQueue)),
      DENIED,
      /permission denied/,
    );
  });

  it("wakes the worker when an event commits", async () => {
    let wake: () => void = () => undefined;
    const notified = new Promise<void>((resolve) => {
      wake = resolve;
    });
    const listener = await NotificationListener.connect({
      url: database.urls.system,
      applicationName: "test-listener",
      channel: WEBHOOK_FANOUT_CHANNEL,
      onNotify: () => wake(),
    });
    try {
      await apiEvent(A);
      await expect(notified).resolves.toBeUndefined();
    } finally {
      await listener.close();
    }
  });
});

describe("fanning out", () => {
  it("creates one pending delivery per enabled, subscribed endpoint of the event's tenant", async () => {
    const all = await endpoint(A);
    const deposits = await endpoint(A, { eventTypes: ["deposit.credited", "exception.opened"] });
    await endpoint(A, { eventTypes: ["outflow.detected"] });
    await endpoint(A, { status: "disabled" });
    await endpoint(A, { status: "auto_disabled" });
    await endpoint(A, { status: "archived" });
    await endpoint(A_MAINNET);
    await endpoint(B);

    const event = await processorEvent(A);
    const result = await drain();
    expect(result).toEqual({ events: 1, deliveries: 2 });

    const rows = await deliveriesOf([event]);
    expect(rows.map((row) => row.endpointId).sort()).toEqual([all, deposits].sort());
    for (const row of rows) {
      expect(row).toMatchObject({ ...A, eventId: event, status: "pending", attemptCount: 0 });
      expect(row.nextAttemptAt).toBeInstanceOf(Date);
    }
    expect(await queued()).toEqual([]);
  });

  it("keeps environments and organizations apart", async () => {
    const testnet = await endpoint(A);
    const mainnet = await endpoint(A_MAINNET);
    const other = await endpoint(B);
    const events = [await apiEvent(A), await apiEvent(A_MAINNET), await apiEvent(B)];
    await drain();
    const rows = await deliveriesOf(events);
    expect(rows.map((row) => [row.eventId, row.endpointId]).sort()).toEqual(
      [
        [events[0], testnet],
        [events[1], mainnet],
        [events[2], other],
      ].sort(),
    );
  });

  it("does not send an endpoint what happened before it existed", async () => {
    const event = await apiEvent(A);
    const later = await endpoint(A);
    await superuser.query("update webhook_endpoints set created_at = now() + interval '1 minute' where id = $1", [
      later,
    ]);
    await drain();
    expect(await deliveriesOf([event])).toEqual([]);
  });

  it("dequeues events nobody subscribes to", async () => {
    await endpoint(A, { eventTypes: ["outflow.detected"] });
    const event = await apiEvent(A, "reconciliation.completed");
    expect(await drain()).toEqual({ events: 1, deliveries: 0 });
    expect(await queued()).not.toContain(event);
  });
});

describe("test pings", () => {
  it("go to their endpoint only, whatever it subscribes to", async () => {
    const target = await endpoint(A, { eventTypes: ["outflow.detected"] });
    await endpoint(A);
    const ping = await apiEvent(A, "webhook.ping", target);
    await drain();
    const rows = await deliveriesOf([ping]);
    expect(rows.map((row) => row.endpointId)).toEqual([target]);
  });

  it("are dropped when their endpoint was disabled in the meantime", async () => {
    const target = await endpoint(A);
    const ping = await apiEvent(A, "webhook.ping", target);
    await superuser.query("update webhook_endpoints set status = 'disabled' where id = $1", [target]);
    expect(await drain()).toEqual({ events: 1, deliveries: 0 });
    expect(await deliveriesOf([ping])).toEqual([]);
  });

  it("an endpoint subscribed to every type does not receive another endpoint's ping", async () => {
    const target = await endpoint(A);
    const bystander = await endpoint(A);
    const ping = await apiEvent(A, "webhook.ping", target);
    await drain();
    expect((await deliveriesOf([ping])).map((row) => row.endpointId)).not.toContain(bystander);
  });
});

describe("exactly once", () => {
  it("a delivery that already exists is not created again, and the event still leaves the queue", async () => {
    const first = await endpoint(A);
    const second = await endpoint(A);
    const event = await processorEvent(A);
    await system.systemTx((tx) =>
      tx.insert(webhookDeliveries).values({
        id: newUuid(),
        ...A,
        eventId: event,
        endpointId: first,
        nextAttemptAt: new Date(),
      }),
    );
    expect(await drain()).toEqual({ events: 1, deliveries: 1 });
    const rows = await deliveriesOf([event]);
    expect(rows.map((row) => row.endpointId).sort()).toEqual([first, second].sort());
    expect(await queued()).toEqual([]);
  });

  it("several workers at once share the queue without duplicates or gaps", async () => {
    const endpoints = [await endpoint(A), await endpoint(A, { eventTypes: ["deposit.credited"] }), await endpoint(A)];
    const events: string[] = [];
    for (let index = 0; index < 120; index++) {
      events.push(await processorEvent(A, index % 2 === 0 ? "deposit.credited" : "outflow.detected"));
    }
    const results = await Promise.all([drain(7), drain(7), drain(7), drain(7)]);
    expect(results.reduce((sum, result) => sum + result.events, 0)).toBe(120);

    const rows = await deliveriesOf(events);
    // Two endpoints take every event, one only deposits (half of them).
    expect(rows).toHaveLength(120 * 2 + 60);
    const pairs = new Set(rows.map((row) => `${row.eventId}/${row.endpointId}`));
    expect(pairs.size).toBe(rows.length);
    for (const event of events) {
      const reached = rows.filter((row) => row.eventId === event).map((row) => row.endpointId);
      expect(reached).toContain(endpoints[0]);
      expect(reached).toContain(endpoints[2]);
    }
    expect(await queued()).toEqual([]);
  });

  it("a fan-out that fails leaves its events queued for the next try", async () => {
    await endpoint(A);
    const event = await processorEvent(A);
    // A worker that claims the batch and then dies: its transaction rolls back.
    await expect(
      system.systemTx(async (tx) => {
        await tx.select().from(webhookFanoutQueue).where(eq(webhookFanoutQueue.eventId, event)).for("update");
        throw new Error("worker crashed");
      }),
    ).rejects.toThrow("worker crashed");
    expect(await queued()).toContain(event);
    expect(await drain()).toEqual({ events: 1, deliveries: 1 });
  });

  it("reports the backlog", async () => {
    expect(await fanOutBacklog(system)).toEqual({ events: 0, oldestAgeSeconds: 0 });
    await apiEvent(A);
    await superuser.query("update webhook_fanout_queue set created_at = now() - interval '30 seconds'");
    const backlog = await fanOutBacklog(system);
    expect(backlog.events).toBe(1);
    expect(backlog.oldestAgeSeconds).toBeGreaterThanOrEqual(29);
  });

  it("refuses a batch size that is not a positive integer", async () => {
    for (const batchSize of [0, -1, 1.5]) {
      await expect(fanOutPendingEvents(system, { batchSize })).rejects.toThrow(RangeError);
    }
  });
});
