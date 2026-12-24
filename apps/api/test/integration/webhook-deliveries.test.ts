// The webhook delivery log and manual retries (P6-T06, webhooks.md §5) against a real PostgreSQL.
// Deliveries and attempts are written by the worker; here they are inserted directly in the states
// a test needs, and the worker's side of a retry is checked with the same claim function it uses.
import { newUuid, parsePublicId, toPublicId, type Uuid } from "@centrava/core";
import { claimDueDeliveries, createSystemDatabase, runMigrations, type SystemDatabase } from "@centrava/db";
import { closePool, startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import { MAX_BULK_RETRY } from "@centrava/schemas";
import type { NestExpressApplication } from "@nestjs/platform-express";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestApp } from "../../src/test-support/app.js";
import { testApiEnv } from "../../src/test-support/env.js";
import { APP_URL, Dashboard, Outbox, type TestUser } from "./support/dashboard.js";

const resolver = async () => [{ address: "93.184.215.14", family: 4 as const }];

type Status = "pending" | "succeeded" | "failed_retrying" | "failed" | "dead";

interface Delivery {
  id: string;
  object: string;
  environment: string;
  endpoint: string;
  event: string;
  event_type: string;
  status: Status;
  attempt_count: number;
  next_attempt_at: string | null;
  last_attempt_at: string | null;
  created_at: string;
  attempts?: Record<string, unknown>[];
}

let database: TestDatabase;
let admin: pg.Pool;
let system: SystemDatabase;
let app: NestExpressApplication;
let dashboard: Dashboard;
let owner: TestUser;
let viewer: TestUser;
let developer: TestUser;
let stranger: TestUser;
let orgId: string;
/** A fresh endpoint per test (public ID and UUID). */
let endpoint: { id: string; uuid: string };

const api = () => request(app.getHttpServer());
const as = (user: TestUser, environment = "testnet") => Dashboard.headers(user, environment);

async function createEndpoint(user = owner): Promise<{ id: string; uuid: string }> {
  const response = await api()
    .post("/v1/webhook-endpoints")
    .set(as(user))
    .send({ url: `https://hooks.example.com/${newUuid()}` });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return { id: response.body.id as string, uuid: parsePublicId("we", response.body.id as string) };
}

/** An event and its delivery to `endpointUuid`, in the given state. */
async function insertDelivery(
  options: { status?: Status; attempts?: number; createdAt?: Date; endpointUuid?: string; type?: string } = {},
): Promise<{ id: string; uuid: string; eventId: string }> {
  const status = options.status ?? "failed";
  const attempts = options.attempts ?? (status === "pending" ? 0 : 1);
  const createdAt = options.createdAt ?? new Date();
  const eventId = newUuid();
  const type = options.type ?? "deposit.credited";
  const endpointUuid = options.endpointUuid ?? endpoint.uuid;
  // A ping names its one endpoint (outbox_events_endpoint_check).
  await admin.query(
    `insert into outbox_events (id, org_id, environment, type, event_key, api_version, payload, created_at, endpoint_id)
     values ($1, $2, 'testnet', $3, $4, '2026-12-15', '{"object":{}}', $5, $6)`,
    [eventId, orgId, type, `${type}:${eventId}`, createdAt, type === "webhook.ping" ? endpointUuid : null],
  );
  const uuid = newUuid();
  const scheduled = status === "pending" || status === "failed_retrying";
  await admin.query(
    `insert into webhook_deliveries (id, org_id, environment, event_id, endpoint_id, status, attempt_count,
       next_attempt_at, last_attempt_at, created_at)
     values ($1, $2, 'testnet', $3, $4, $5, $6, $7, $8, $9)`,
    [
      uuid,
      orgId,
      eventId,
      endpointUuid,
      status,
      attempts,
      scheduled ? new Date(Date.now() + 3_600_000) : null,
      attempts > 0 ? createdAt : null,
      createdAt,
    ],
  );
  for (let n = 1; n <= attempts; n++) {
    await admin.query(
      `insert into webhook_attempts (id, org_id, environment, delivery_id, attempt_number, attempted_at, duration_ms,
         response_status, response_body_excerpt, error_code)
       values ($1, $2, 'testnet', $3, $4, $5, $6, $7, $8, $9)`,
      [
        newUuid(),
        orgId,
        uuid,
        n,
        new Date(createdAt.getTime() + n * 1000),
        40 + n,
        n % 2 === 1 ? 503 : null,
        n % 2 === 1 ? "busy" : null,
        n % 2 === 1 ? null : "timeout",
      ],
    );
  }
  return { id: toPublicId("wd", uuid as Uuid), uuid, eventId: toPublicId("evt", eventId as Uuid) };
}

async function row(uuid: string) {
  const { rows } = await admin.query<{ status: Status; attempt_count: number; next_attempt_at: Date | null }>(
    "select status, attempt_count, next_attempt_at from webhook_deliveries where id = $1",
    [uuid],
  );
  return rows[0];
}

async function auditEntries(targetUuid: string) {
  const { rows } = await admin.query<{ metadata: Record<string, unknown>; target_type: string; actor_type: string }>(
    "select metadata, target_type, actor_type from audit_logs where action = 'webhook_delivery.manual_retry' and target_id = $1 order by created_at",
    [targetUuid],
  );
  return rows;
}

const list = (query: string, user = owner) => api().get(`/v1/webhook-deliveries${query}`).set(as(user));
const retry = (id: string, user = owner) =>
  api().post(`/v1/webhook-deliveries/${id}/retry`).set(as(user)).set("Idempotency-Key", `"${newUuid()}"`);
const bulk = (endpointId: string, body: object, user = owner) =>
  api()
    .post(`/v1/webhook-endpoints/${endpointId}/retry-deliveries`)
    .set(as(user))
    .set("Idempotency-Key", `"${newUuid()}"`)
    .send(body);

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  admin = new pg.Pool({ connectionString: database.urls.superuser, max: 2 });
  system = createSystemDatabase({ url: database.urls.system, applicationName: "deliveries-test", max: 2 });
  const outbox = new Outbox();
  app = await createTestApp({
    env: testApiEnv({ DATABASE_URL_APP: database.urls.app, DATABASE_URL_AUTH: database.urls.auth, APP_URL }),
    emailSender: outbox,
    webhookResolver: resolver,
  });
  dashboard = new Dashboard(app, outbox, admin);
  owner = await dashboard.newUser();
  viewer = await dashboard.newUser();
  developer = await dashboard.newUser();
  orgId = await dashboard.newOrganization(owner);
  await dashboard.join(viewer, orgId, "viewer");
  await dashboard.join(developer, orgId, "developer");
  stranger = await dashboard.newUser();
  await dashboard.newOrganization(stranger);
});

beforeEach(async () => {
  // At most 16 endpoints per environment: archive the previous test's, directly.
  await admin.query("update webhook_endpoints set status = 'archived' where org_id = $1", [orgId]);
  // Earlier tests' queued deliveries must not be claimed by the claim checks below.
  await admin.query(
    "update webhook_deliveries set status = 'failed', next_attempt_at = null where status in ('pending', 'failed_retrying')",
  );
  endpoint = await createEndpoint();
});

afterAll(async () => {
  await app?.close();
  await system?.close();
  await closePool(admin);
  await database?.stop();
});

describe("the delivery log", () => {
  it("lists deliveries newest first, with filters and stable pages", async () => {
    const t0 = Date.now() - 600_000;
    const old = await insertDelivery({ status: "succeeded", createdAt: new Date(t0) });
    const failed = await insertDelivery({ status: "failed", createdAt: new Date(t0 + 60_000) });
    const dead = await insertDelivery({ status: "dead", attempts: 8, createdAt: new Date(t0 + 120_000) });
    const other = await createEndpoint();
    const elsewhere = await insertDelivery({ endpointUuid: other.uuid, createdAt: new Date(t0 + 180_000) });

    const all = await list(`?endpoint=${endpoint.id}`);
    expect(all.status).toBe(200);
    expect((all.body.data as Delivery[]).map((d) => d.id)).toEqual([dead.id, failed.id, old.id]);
    expect(all.body.data[0]).toEqual({
      id: dead.id,
      object: "webhook_delivery",
      environment: "testnet",
      endpoint: endpoint.id,
      event: dead.eventId,
      event_type: "deposit.credited",
      status: "dead",
      attempt_count: 8,
      next_attempt_at: null,
      last_attempt_at: expect.any(String),
      created_at: new Date(t0 + 120_000).toISOString(),
    });
    expect(all.body.data[0]).not.toHaveProperty("attempts");

    const statuses = await list(`?endpoint=${endpoint.id}&status=failed&status=dead`);
    expect((statuses.body.data as Delivery[]).map((d) => d.id)).toEqual([dead.id, failed.id]);
    const byEvent = await list(`?event=${elsewhere.eventId}`);
    // insertDelivery uses the event's UUID as the ID of the object the event is about.
    const about = (prefix: "dep" | "out", eventId: string) => toPublicId(prefix, parsePublicId("evt", eventId) as Uuid);
    const byDeposit = await list(`?deposit=${about("dep", elsewhere.eventId)}`);
    expect(byDeposit.body.data.map((d: Delivery) => d.id)).toEqual([elsewhere.id]);
    const outflow = await insertDelivery({ type: "outflow.detected", endpointUuid: (await createEndpoint()).uuid });
    expect((await list(`?outflow=${about("out", outflow.eventId)}`)).body.data).toMatchObject([{ id: outflow.id }]);
    expect((await list(`?deposit=${about("dep", outflow.eventId)}`)).body.data).toEqual([]);
    expect((byEvent.body.data as Delivery[]).map((d) => d.id)).toEqual([elsewhere.id]);
    const range = await list(
      `?endpoint=${endpoint.id}&created[gte]=${new Date(t0 + 60_000).toISOString()}&created[lt]=${new Date(t0 + 120_000).toISOString()}`,
    );
    expect((range.body.data as Delivery[]).map((d) => d.id)).toEqual([failed.id]);

    const page1 = await list(`?endpoint=${endpoint.id}&limit=2`);
    expect(page1.body).toMatchObject({ has_more: true, next_cursor: failed.id });
    const page2 = await list(`?endpoint=${endpoint.id}&limit=2&starting_after=${page1.body.next_cursor}`);
    expect(page2.body).toMatchObject({ has_more: false, next_cursor: null });
    expect((page2.body.data as Delivery[]).map((d) => d.id)).toEqual([old.id]);
  });

  it("shows a delivery with its attempts, oldest first", async () => {
    const delivery = await insertDelivery({ status: "failed_retrying", attempts: 2, type: "webhook.ping" });
    const response = await api().get(`/v1/webhook-deliveries/${delivery.id}`).set(as(developer));
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ id: delivery.id, event_type: "webhook.ping", status: "failed_retrying" });
    expect(response.body.attempts).toEqual([
      {
        attempt_number: 1,
        attempted_at: expect.any(String),
        duration_ms: 41,
        response_status: 503,
        response_body_excerpt: "busy",
        error_code: null,
      },
      {
        attempt_number: 2,
        attempted_at: expect.any(String),
        duration_ms: 42,
        response_status: null,
        response_body_excerpt: null,
        error_code: "timeout",
      },
    ]);
  });

  it("is hidden from other organizations and from roles without webhooks:read", async () => {
    const delivery = await insertDelivery();
    const foreign = await api().get(`/v1/webhook-deliveries/${delivery.id}`).set(as(stranger));
    expect(foreign.status).toBe(404);
    expect((await list("", stranger)).body.data).toEqual([]);
    expect((await retry(delivery.id, stranger)).status).toBe(404);
    expect((await bulk(endpoint.id, { created: { gte: "2020-01-01T00:00:00Z" } }, stranger)).status).toBe(404);
    expect((await list("", viewer)).status).toBe(403);
    expect((await retry(delivery.id, viewer)).status).toBe(403);
    expect(await row(delivery.uuid)).toMatchObject({ status: "failed" });
  });
});

describe("retrying one delivery", () => {
  it("gives a dead delivery one more attempt, picked up by the worker as a manual retry", async () => {
    const delivery = await insertDelivery({ status: "dead", attempts: 8 });
    const before = Date.now();
    const response = await retry(delivery.id, developer);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ id: delivery.id, status: "pending", attempt_count: 8 });
    const next = new Date(response.body.next_attempt_at as string).getTime();
    expect(next).toBeGreaterThanOrEqual(before - 1_000);
    expect(next).toBeLessThanOrEqual(Date.now() + 1_000);

    const [entry, ...more] = await auditEntries(delivery.uuid);
    expect(more).toEqual([]);
    expect(entry).toMatchObject({ target_type: "webhook_delivery", actor_type: "user" });
    expect(entry?.metadata).toEqual({ endpoint: endpoint.id, event: delivery.eventId, from_status: "dead" });

    const claimed = await claimDueDeliveries(system, { now: new Date(Date.now() + 1_000), limit: 10 });
    expect(claimed.map((d) => ({ id: d.id, manual: d.manual, attemptCount: d.attemptCount }))).toEqual([
      { id: delivery.uuid, manual: true, attemptCount: 8 },
    ]);
  });

  it("brings a failed_retrying delivery forward, keeping its automatic retries", async () => {
    const delivery = await insertDelivery({ status: "failed_retrying", attempts: 3 });
    const response = await retry(delivery.id);
    expect(response.body).toMatchObject({ status: "failed_retrying", attempt_count: 3 });
    expect(new Date(response.body.next_attempt_at as string).getTime()).toBeLessThanOrEqual(Date.now() + 1_000);
    expect((await auditEntries(delivery.uuid))[0]?.metadata).toMatchObject({ from_status: "failed_retrying" });
    const [claimed] = await claimDueDeliveries(system, { now: new Date(Date.now() + 1_000), limit: 10 });
    expect(claimed).toMatchObject({ id: delivery.uuid, manual: false });
  });

  it("resends a succeeded or failed delivery", async () => {
    for (const status of ["succeeded", "failed"] as const) {
      const delivery = await insertDelivery({ status });
      const response = await retry(delivery.id);
      expect(response.body.status, status).toBe("pending");
      expect((await auditEntries(delivery.uuid))[0]?.metadata).toMatchObject({ from_status: status });
    }
  });

  it("leaves a pending delivery as it is, without an audit entry", async () => {
    const delivery = await insertDelivery({ status: "pending" });
    const before = await row(delivery.uuid);
    const response = await retry(delivery.id);
    expect(response.status).toBe(200);
    expect(response.body.status).toBe("pending");
    expect(await row(delivery.uuid)).toEqual(before);
    expect(await auditEntries(delivery.uuid)).toEqual([]);
  });

  it("refuses when the endpoint is disabled or deleted", async () => {
    const delivery = await insertDelivery({ status: "dead", attempts: 8 });
    await api().patch(`/v1/webhook-endpoints/${endpoint.id}`).set(as(owner)).send({ status: "disabled" });
    const disabled = await retry(delivery.id);
    expect(disabled.status).toBe(409);
    expect(disabled.body.code).toBe("webhook_endpoint_disabled");

    await api().delete(`/v1/webhook-endpoints/${endpoint.id}`).set(as(owner));
    const archived = await retry(delivery.id);
    expect(archived.status).toBe(409);
    expect(archived.body.code).toBe("webhook_endpoint_archived");
    expect(await row(delivery.uuid)).toMatchObject({ status: "dead", next_attempt_at: null });
    expect(await auditEntries(delivery.uuid)).toEqual([]);
  });

  it("answers 404 for an unknown delivery", async () => {
    const response = await retry(toPublicId("wd", newUuid() as Uuid));
    expect(response.status).toBe(404);
  });
});

describe("retrying an endpoint's failed deliveries", () => {
  it("queues the failed and dead deliveries in the range, oldest first, and audits the batch", async () => {
    const t0 = Date.now() - 3_600_000;
    const at = (minutes: number) => new Date(t0 + minutes * 60_000);
    const tooEarly = await insertDelivery({ status: "failed", createdAt: at(0) });
    const failed = await insertDelivery({ status: "failed", createdAt: at(10) });
    const dead = await insertDelivery({ status: "dead", attempts: 8, createdAt: at(20) });
    const succeeded = await insertDelivery({ status: "succeeded", createdAt: at(30) });
    const retrying = await insertDelivery({ status: "failed_retrying", createdAt: at(40) });
    const tooLate = await insertDelivery({ status: "dead", createdAt: at(50) });
    const other = await createEndpoint();
    const otherEndpoint = await insertDelivery({ status: "failed", endpointUuid: other.uuid, createdAt: at(15) });

    const response = await bulk(endpoint.id, {
      created: { gte: at(5).toISOString(), lt: at(45).toISOString() },
    });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body).toEqual({ object: "webhook_delivery_retry", retried: 2, has_more: false });

    expect(await row(failed.uuid)).toMatchObject({ status: "pending", attempt_count: 1 });
    expect(await row(dead.uuid)).toMatchObject({ status: "pending", attempt_count: 8 });
    expect((await row(tooEarly.uuid))?.status).toBe("failed");
    expect((await row(succeeded.uuid))?.status).toBe("succeeded");
    expect((await row(retrying.uuid))?.status).toBe("failed_retrying");
    expect((await row(tooLate.uuid))?.status).toBe("dead");
    expect((await row(otherEndpoint.uuid))?.status).toBe("failed");

    const [entry] = await auditEntries(endpoint.uuid);
    expect(entry).toMatchObject({ target_type: "webhook_endpoint" });
    expect(entry?.metadata).toEqual({
      bulk: true,
      statuses: ["failed", "dead"],
      created: { gte: at(5).toISOString(), lt: at(45).toISOString() },
      retried: 2,
      has_more: false,
    });

    const claimed = await claimDueDeliveries(system, { now: new Date(Date.now() + 1_000), limit: 10 });
    expect(claimed.map((d) => d.id).sort()).toEqual([failed.uuid, dead.uuid].sort());
    expect(claimed.every((d) => d.manual)).toBe(true);
  });

  it("can be limited to one status, and defaults the end of the range to now", async () => {
    const failed = await insertDelivery({ status: "failed" });
    const dead = await insertDelivery({ status: "dead" });
    const response = await bulk(endpoint.id, {
      created: { gte: new Date(Date.now() - 60_000).toISOString() },
      status: ["dead"],
    });
    expect(response.body).toMatchObject({ retried: 1 });
    expect((await row(dead.uuid))?.status).toBe("pending");
    expect((await row(failed.uuid))?.status).toBe("failed");
  });

  it(`queues at most ${MAX_BULK_RETRY} per call and says when more remain`, async () => {
    const createdAt = new Date(Date.now() - 60_000);
    await admin.query(
      `with events as (
         insert into outbox_events (id, org_id, environment, type, event_key, api_version, payload, created_at)
         select uuidv7(), $1, 'testnet', 'deposit.credited', 'bulk:' || g || ':' || $2::text, '2026-12-15', '{"object":{}}', $3
         from generate_series(1, $4::int) g
         returning id
       )
       insert into webhook_deliveries (id, org_id, environment, event_id, endpoint_id, status, attempt_count, created_at)
       select uuidv7(), $1, 'testnet', id, $2::uuid, 'failed', 1, $3 from events`,
      [orgId, endpoint.uuid, createdAt, MAX_BULK_RETRY + 1],
    );
    const body = { created: { gte: new Date(createdAt.getTime() - 1).toISOString() } };
    const first = await bulk(endpoint.id, body);
    expect(first.body).toEqual({ object: "webhook_delivery_retry", retried: MAX_BULK_RETRY, has_more: true });
    const second = await bulk(endpoint.id, body);
    expect(second.body).toEqual({ object: "webhook_delivery_retry", retried: 1, has_more: false });
    const third = await bulk(endpoint.id, body);
    expect(third.body).toEqual({ object: "webhook_delivery_retry", retried: 0, has_more: false });
    // Two audit entries: an empty batch changes nothing and is not recorded.
    expect(await auditEntries(endpoint.uuid)).toHaveLength(2);
  });

  it("refuses an empty or reversed range, and a disabled endpoint", async () => {
    const reversed = await bulk(endpoint.id, {
      created: { gte: "2026-12-02T00:00:00Z", lt: "2026-12-01T00:00:00Z" },
    });
    expect(reversed.status).toBe(400);
    expect((await bulk(endpoint.id, {})).status).toBe(400);
    expect((await bulk(endpoint.id, { created: { gte: "2026-12-01T00:00:00Z" }, status: ["succeeded"] })).status).toBe(
      400,
    );

    await api().patch(`/v1/webhook-endpoints/${endpoint.id}`).set(as(owner)).send({ status: "disabled" });
    const disabled = await bulk(endpoint.id, { created: { gte: "2026-12-01T00:00:00Z" } });
    expect(disabled.status).toBe(409);
    expect(disabled.body.code).toBe("webhook_endpoint_disabled");
  });
});
