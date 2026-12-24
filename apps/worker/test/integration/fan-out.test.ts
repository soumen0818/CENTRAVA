// The worker's fan-out end to end (P6-T04): the real worker module against a throw-away
// PostgreSQL. An event committed by anyone becomes deliveries without anything else calling the
// worker (the trigger's notification wakes it), the metrics count it, and shutdown is clean.
import { randomBytes } from "node:crypto";
import { newUuid } from "@centrava/core";
import { runMigrations } from "@centrava/db";
import { closePool, startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { configureApp } from "../../src/bootstrap.js";
import { testWorkerEnv } from "../../src/test-support/env.js";

let database: TestDatabase;
let superuser: pg.Pool;
let app: INestApplication;
const orgId = newUuid();

async function insertEndpoint(eventTypes: string[] = []): Promise<string> {
  const id = newUuid();
  await superuser.query(
    `insert into webhook_endpoints (id, org_id, environment, url, event_types, secret_ciphertext, created_by)
     values ($1, $2, 'testnet', $3, $4, $5, $6)`,
    [id, orgId, `https://merchant.example/hooks/${id}`, eventTypes, randomBytes(60), newUuid()],
  );
  return id;
}

async function insertEvent(type: string): Promise<string> {
  const id = newUuid();
  await superuser.query(
    `insert into outbox_events (id, org_id, environment, type, event_key, api_version, payload)
     values ($1, $2, 'testnet', $3, $4, '2026-12-15', '{"object":{}}')`,
    [id, orgId, type, `${type}:${id}`],
  );
  return id;
}

async function deliveriesOf(eventId: string): Promise<string[]> {
  const { rows } = await superuser.query<{ endpoint_id: string }>(
    "select endpoint_id from webhook_deliveries where event_id = $1 and status = 'pending' order by endpoint_id",
    [eventId],
  );
  return rows.map((row) => row.endpoint_id);
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  superuser = new pg.Pool({ connectionString: database.urls.superuser, max: 2 });
  await superuser.query("insert into organizations (id, name, slug) values ($1, 'Acme', $2)", [orgId, `acme-${orgId}`]);
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule.register(testWorkerEnv({ DATABASE_URL_SYSTEM: database.urls.system }), { webhooks: true })],
  }).compile();
  app = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();
});

afterAll(async () => {
  await app?.close();
  await closePool(superuser);
  await database?.stop();
});

describe("the worker's fan-out", () => {
  it("turns committed events into deliveries on its own, for subscribed endpoints only", async () => {
    const all = await insertEndpoint();
    const deposits = await insertEndpoint(["deposit.credited"]);
    await insertEndpoint(["outflow.detected"]);

    const event = await insertEvent("deposit.credited");
    await vi.waitFor(async () => expect(await deliveriesOf(event)).toEqual([all, deposits].sort()), {
      timeout: 10_000,
      interval: 50,
    });
    const { rows } = await superuser.query("select 1 from webhook_fanout_queue");
    expect(rows).toHaveLength(0);

    const metrics = await request(app.getHttpServer()).get("/metrics");
    expect(metrics.status).toBe(200);
    expect(metrics.text).toMatch(/^centrava_webhook_fanout_events_total\{service="worker"\} 1$/m);
    expect(metrics.text).toMatch(/^centrava_webhook_deliveries_created_total\{service="worker"\} 2$/m);
    expect(metrics.text).toMatch(/^centrava_webhook_fanout_backlog_events\{service="worker"\} 0$/m);
  });

  it("keeps up with a burst", async () => {
    const endpoint = await insertEndpoint();
    const events = await Promise.all(Array.from({ length: 50 }, () => insertEvent("exception.opened")));
    await vi.waitFor(
      async () => {
        const { rows } = await superuser.query<{ count: number }>(
          "select count(*)::int as count from webhook_deliveries where endpoint_id = $1 and event_id = any($2)",
          [endpoint, events],
        );
        expect(rows[0]?.count).toBe(50);
      },
      { timeout: 10_000, interval: 50 },
    );
  });
});
