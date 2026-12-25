// The webhook dispatcher (P6-T05) against a throw-away PostgreSQL and a real HTTP receiver on
// 127.0.0.1 (allowed only because ALLOW_HTTP_WEBHOOKS is on and the endpoints are testnet). Most
// tests drive the Dispatcher with a fake clock, so the whole 27-hour retry schedule runs in
// milliseconds; the last one runs the real worker module end to end.
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { newUuid, toPublicId, type Uuid } from "@centrava/core";
import { createSecretBox, generateWebhookSecret, verifyWebhook } from "@centrava/core/webhooks";
import { createSystemDatabase, runMigrations, type SystemDatabase } from "@centrava/db";
import { closePool, startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import { verifyWebhook as verifyWithSdk } from "@centrava/sdk/webhooks";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { configureApp } from "../../src/bootstrap.js";
import { testWorkerEnv } from "../../src/test-support/env.js";
import { MAX_ATTEMPTS, RETRY_SCHEDULE_MS } from "../../src/webhooks/dispatch/delivery-policy.js";
import { Dispatcher, WEBHOOK_USER_AGENT } from "../../src/webhooks/dispatch/dispatcher.js";

const KEK = "test-only-kek-0123456789abcdef0123456789abcd";
const secretBox = createSecretBox(KEK);

interface Received {
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

let database: TestDatabase;
let superuser: pg.Pool;
let system: SystemDatabase;
let server: Server;
let baseUrl: string;
const received: Received[] = [];
/** The receiver's answer per request path (default 200 "ok"). */
const answers = new Map<string, { status: number; body?: string }>();

let clock = new Date("2027-01-04T09:00:00.000Z");
const dispatcher = () =>
  new Dispatcher({ database: system, secretBox, allowHttpOnTestnet: true, clock: () => clock, random: () => 0.5 });

let orgId: string;

async function insertEndpoint(options: { previousSecret?: string; previousUntil?: Date; garbled?: boolean } = {}) {
  const id = newUuid();
  const secret = generateWebhookSecret();
  const context = { orgId, environment: "testnet", endpointId: id };
  await superuser.query(
    `insert into webhook_endpoints (id, org_id, environment, url, event_types, secret_ciphertext,
       previous_secret_ciphertext, previous_secret_expires_at, created_by)
     values ($1, $2, 'testnet', $3, '{}', $4, $5, $6, $7)`,
    [
      id,
      orgId,
      `${baseUrl}/hooks/${id}?token=do-not-log`,
      options.garbled === true ? Buffer.from("not a sealed secret") : secretBox.seal(secret, context),
      options.previousSecret === undefined ? null : secretBox.seal(options.previousSecret, context),
      options.previousUntil ?? null,
      newUuid(),
    ],
  );
  return { id, secret, path: `/hooks/${id}` };
}

async function insertEvent(type = "deposit.credited"): Promise<string> {
  const id = newUuid();
  await superuser.query(
    `insert into outbox_events (id, org_id, environment, type, event_key, api_version, payload)
     values ($1, $2, 'testnet', $3, $4, '2026-12-15', '{"object":{"id":"dep_x","amount":"10000000"}}')`,
    [id, orgId, type, `${type}:${id}`],
  );
  return id;
}

/** A delivery due at the fake clock's current time (the fan-out's job, done by hand here). */
async function insertDelivery(endpointId: string, eventId?: string): Promise<{ id: string; eventId: string }> {
  const event = eventId ?? (await insertEvent());
  const id = newUuid();
  await superuser.query(
    `insert into webhook_deliveries (id, org_id, environment, event_id, endpoint_id, next_attempt_at)
     values ($1, $2, 'testnet', $3, $4, $5)`,
    [id, orgId, event, endpointId, clock],
  );
  return { id, eventId: event };
}

async function delivery(id: string) {
  const { rows } = await superuser.query<{
    status: string;
    attempt_count: number;
    next_attempt_at: Date | null;
    last_attempt_at: Date | null;
    locked_until: Date | null;
  }>(
    "select status, attempt_count, next_attempt_at, last_attempt_at, locked_until from webhook_deliveries where id = $1",
    [id],
  );
  return rows[0];
}

async function attempts(deliveryId: string) {
  const { rows } = await superuser.query<{
    attempt_number: number;
    attempted_at: Date;
    response_status: number | null;
    response_body_excerpt: string | null;
    error_code: string | null;
  }>(
    `select attempt_number, attempted_at, response_status, response_body_excerpt, error_code
     from webhook_attempts where delivery_id = $1 order by attempt_number`,
    [deliveryId],
  );
  return rows;
}

async function exceptionsFor(endpointId: string) {
  const { rows } = await superuser.query<{
    id: string;
    type: string;
    severity: string;
    status: string;
    title: string;
    details: Record<string, unknown>;
  }>(
    "select id, type, severity, status, title, details from exceptions where subject_type = 'webhook_endpoint' and subject_id = $1",
    [endpointId],
  );
  return rows;
}

async function exceptionOpenedEvents(exceptionId: string) {
  const { rows } = await superuser.query<{ payload: { object: Record<string, unknown> } }>(
    "select payload from outbox_events where type = 'exception.opened' and event_key = $1",
    [`exception.opened:${exceptionId}`],
  );
  return rows;
}

/** One dispatcher pass: claim what is due and attempt it all. */
async function pass(limit = 50) {
  const d = dispatcher();
  const claimed = await d.claim(limit);
  return Promise.all(claimed.map((item) => d.attempt(item)));
}

const received_for = (path: string) => received.filter((request) => request.path === path);

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  superuser = new pg.Pool({ connectionString: database.urls.superuser, max: 2 });
  system = createSystemDatabase({ url: database.urls.system, applicationName: "dispatch-test", max: 4 });
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const path = (req.url ?? "").split("?")[0] ?? "";
      received.push({ path, headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
      const answer = answers.get(path) ?? { status: 200, body: "ok" };
      res.writeHead(answer.status, { "content-type": "text/plain" });
      res.end(answer.body ?? "");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(async () => {
  // A fresh organization per test, so exceptions and caps do not interfere.
  orgId = newUuid();
  await superuser.query("insert into organizations (id, name, slug) values ($1, 'Acme', $2)", [orgId, `acme-${orgId}`]);
  // Earlier tests may leave due deliveries of other organizations: make them not due.
  await superuser.query(
    "update webhook_deliveries set status = 'failed', next_attempt_at = null where status in ('pending', 'failed_retrying')",
  );
});

afterAll(async () => {
  await new Promise((resolve) => server?.close(resolve));
  await system?.close();
  await closePool(superuser);
  await database?.stop();
});

describe("the retry schedule (fake clock)", () => {
  it("retries a failing endpoint 7 times on schedule, then dead-letters it, with one event ID throughout", async () => {
    const endpoint = await insertEndpoint();
    answers.set(endpoint.path, { status: 503, body: "busy" });
    const { id, eventId } = await insertDelivery(endpoint.id);
    const expectedId = toPublicId("evt", eventId as Uuid);
    const start = clock.getTime();
    let due = start;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      // One millisecond early: nothing to do.
      clock = new Date(due - 1);
      expect(await dispatcher().claim(10)).toEqual([]);

      clock = new Date(due);
      const reports = await pass();
      expect(reports).toHaveLength(1);
      expect(reports[0]).toMatchObject({ attemptNumber: attempt, recorded: true });

      const row = await delivery(id);
      expect(row?.attempt_count).toBe(attempt);
      expect(row?.last_attempt_at).toEqual(clock);
      expect(row?.locked_until).toBeNull();
      if (attempt < MAX_ATTEMPTS) {
        const delay = RETRY_SCHEDULE_MS[attempt - 1] ?? 0;
        expect(row?.status).toBe("failed_retrying");
        expect(row?.next_attempt_at).toEqual(new Date(due + delay)); // random 0.5: no jitter
        due += delay;
      } else {
        expect(row?.status).toBe("dead");
        expect(row?.next_attempt_at).toBeNull();
      }
    }

    // About 27½ hours from the first attempt to the last.
    expect((due - start) / 3_600_000).toBeCloseTo(27.58, 2);
    // Nothing more is ever claimed.
    clock = new Date(due + 365 * 86_400_000);
    expect(await dispatcher().claim(10)).toEqual([]);

    const sent = received_for(endpoint.path);
    expect(sent).toHaveLength(MAX_ATTEMPTS);
    const bodies = new Set(sent.map((request) => request.body));
    expect(bodies.size).toBe(1); // the same bytes every time
    let previousTimestamp = 0;
    for (const request of sent) {
      expect(request.headers["webhook-id"]).toBe(expectedId);
      const verified = verifyWebhook({
        body: request.body,
        headers: request.headers,
        secrets: [endpoint.secret],
        now: new Date(Number(request.headers["webhook-timestamp"]) * 1000),
      });
      expect(verified.id).toBe(expectedId);
      // What a customer runs: the SDK accepts the same delivery and returns the event.
      const event = verifyWithSdk({
        payload: request.body,
        headers: request.headers,
        secret: endpoint.secret,
        now: new Date(Number(request.headers["webhook-timestamp"]) * 1000),
      });
      expect(event.id).toBe(expectedId);
      // Each attempt is signed with its own (later) time.
      expect(verified.timestamp).toBeGreaterThan(previousTimestamp);
      previousTimestamp = verified.timestamp;
    }

    const log = await attempts(id);
    expect(log.map((row) => row.attempt_number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(log.every((row) => row.response_status === 503 && row.response_body_excerpt === "busy")).toBe(true);

    const [exception, ...others] = await exceptionsFor(endpoint.id);
    expect(others).toEqual([]);
    expect(exception).toMatchObject({ type: "webhook_dead_letter", severity: "warning", status: "open" });
    expect(exception?.details).toMatchObject({
      endpoint: toPublicId("we", endpoint.id as Uuid),
      delivery: toPublicId("wd", id as Uuid),
      event: expectedId,
      attempts: 8,
      last_response_status: 503,
      host: new URL(baseUrl).host,
    });
    // The URL's path and query (which may hold tokens) are kept out of the exception.
    expect(JSON.stringify(exception)).not.toContain("do-not-log");
    expect(JSON.stringify(exception)).not.toContain("/hooks/");
    expect(await exceptionOpenedEvents(exception?.id ?? "")).toHaveLength(1);
  });

  it("sends the event envelope, signed, with the content type and user agent", async () => {
    const endpoint = await insertEndpoint();
    const { id, eventId } = await insertDelivery(endpoint.id);
    const [report] = await pass();
    expect(report?.outcome.status).toBe("succeeded");
    expect(await delivery(id)).toMatchObject({ status: "succeeded", attempt_count: 1, next_attempt_at: null });

    const [sent] = received_for(endpoint.path);
    expect(sent?.headers["content-type"]).toBe("application/json");
    expect(sent?.headers["user-agent"]).toBe(WEBHOOK_USER_AGENT);
    expect(sent?.headers["webhook-timestamp"]).toBe(String(Math.floor(clock.getTime() / 1000)));
    expect(JSON.parse(sent?.body ?? "")).toEqual({
      id: toPublicId("evt", eventId as Uuid),
      object: "event",
      type: "deposit.credited",
      api_version: "2026-12-15",
      created_at: expect.any(String),
      environment: "testnet",
      data: { object: { id: "dep_x", amount: "10000000" } },
    });
    expect((await attempts(id))[0]).toMatchObject({ attempt_number: 1, response_status: 200, error_code: null });
  });

  it("signs with both secrets during a rotation overlap, and with the new one only after it", async () => {
    const previous = generateWebhookSecret();
    const endpoint = await insertEndpoint({
      previousSecret: previous,
      previousUntil: new Date(clock.getTime() + 60_000),
    });
    await insertDelivery(endpoint.id);
    await pass();
    clock = new Date(clock.getTime() + 60_000); // the overlap has ended (expiry is exclusive)
    await insertDelivery(endpoint.id);
    await pass();

    const [during, after] = received_for(endpoint.path);
    expect(String(during?.headers["webhook-signature"]).split(" ")).toHaveLength(2);
    expect(String(after?.headers["webhook-signature"]).split(" ")).toHaveLength(1);
    for (const secret of [endpoint.secret, previous]) {
      expect(() =>
        verifyWebhook({
          body: during?.body ?? "",
          headers: during?.headers ?? {},
          secrets: [secret],
          now: new Date(clock.getTime() - 60_000),
        }),
      ).not.toThrow();
      const { body: payload = "", headers = {} } = during ?? {};
      const now = new Date(clock.getTime() - 60_000);
      expect(verifyWithSdk({ payload, headers, secret, now }).id).toBe(headers["webhook-id"]);
    }
    expect(() =>
      verifyWebhook({ body: after?.body ?? "", headers: after?.headers ?? {}, secrets: [previous], now: clock }),
    ).toThrow();
  });
});

describe("answers that end a delivery", () => {
  it("disables the endpoint on 410 Gone and tells the organization", async () => {
    const endpoint = await insertEndpoint();
    answers.set(endpoint.path, { status: 410, body: "gone" });
    const first = await insertDelivery(endpoint.id);
    const second = await insertDelivery(endpoint.id);
    // One at a time: the second must not be sent once the endpoint is disabled.
    const d = dispatcher();
    const [claimed] = await d.claim(1);
    expect(claimed?.id).toBe([first.id, second.id].sort()[0]);
    if (claimed === undefined) throw new Error("nothing claimed");
    await d.attempt(claimed);

    const { rows } = await superuser.query<{ status: string }>("select status from webhook_endpoints where id = $1", [
      endpoint.id,
    ]);
    expect(rows[0]?.status).toBe("auto_disabled");
    expect(await delivery(claimed.id)).toMatchObject({ status: "failed", next_attempt_at: null });

    const [exception] = await exceptionsFor(endpoint.id);
    expect(exception).toMatchObject({ type: "webhook_endpoint_disabled", severity: "warning", status: "open" });
    expect(exception?.details).toMatchObject({ last_response_status: 410 });
    const [announced] = await exceptionOpenedEvents(exception?.id ?? "");
    expect(announced?.payload.object).toMatchObject({
      object: "exception",
      type: "webhook_endpoint_disabled",
      subject: { type: "webhook_endpoint", id: toPublicId("we", endpoint.id as Uuid) },
    });

    // The other delivery waits (still pending) until someone enables the endpoint again.
    expect(await dispatcher().claim(10)).toEqual([]);
    const other = claimed.id === first.id ? second.id : first.id;
    expect(await delivery(other)).toMatchObject({ status: "pending", attempt_count: 0 });
    expect(received_for(endpoint.path)).toHaveLength(1);
  });

  it("fails a 4xx at once, without retries, keeping the response excerpt", async () => {
    const endpoint = await insertEndpoint();
    answers.set(endpoint.path, { status: 400, body: `bad\u0000 request ${"x".repeat(3000)}` });
    const { id } = await insertDelivery(endpoint.id);
    await pass();
    expect(await delivery(id)).toMatchObject({ status: "failed", attempt_count: 1, next_attempt_at: null });
    const [attempt] = await attempts(id);
    expect(attempt?.response_status).toBe(400);
    expect(attempt?.response_body_excerpt?.startsWith("bad request x")).toBe(true);
    expect(Buffer.byteLength(attempt?.response_body_excerpt ?? "")).toBeLessThanOrEqual(2048);
    expect(await exceptionsFor(endpoint.id)).toEqual([]);
  });

  it("retries a connection failure, naming the error", async () => {
    const endpoint = await insertEndpoint();
    await superuser.query("update webhook_endpoints set url = 'http://127.0.0.1:1/closed' where id = $1", [
      endpoint.id,
    ]);
    const { id } = await insertDelivery(endpoint.id);
    await pass();
    expect(await delivery(id)).toMatchObject({
      status: "failed_retrying",
      next_attempt_at: new Date(clock.getTime() + 5_000),
    });
    expect((await attempts(id))[0]).toMatchObject({ response_status: null, error_code: "connection" });
  });

  it("retries without sending when the secret cannot be opened", async () => {
    const endpoint = await insertEndpoint({ garbled: true });
    const { id } = await insertDelivery(endpoint.id);
    await pass();
    expect(await delivery(id)).toMatchObject({ status: "failed_retrying", attempt_count: 1 });
    expect((await attempts(id))[0]?.error_code).toBe("secret_unavailable");
    expect(received_for(endpoint.path)).toEqual([]);
  });

  it("fails the deliveries of a deleted endpoint without sending them", async () => {
    const endpoint = await insertEndpoint();
    const { id } = await insertDelivery(endpoint.id);
    await superuser.query("update webhook_endpoints set status = 'archived' where id = $1", [endpoint.id]);
    expect(await dispatcher().claim(10)).toEqual([]);
    expect(await delivery(id)).toMatchObject({ status: "failed", attempt_count: 0, next_attempt_at: null });
    expect(await attempts(id)).toEqual([]);
  });
});

describe("manual retries (P6-T06)", () => {
  /** What the API's retry does to a finished delivery: back to pending, due now. */
  const retryByHand = (id: string) =>
    superuser.query("update webhook_deliveries set status = 'pending', next_attempt_at = $2 where id = $1", [
      id,
      clock,
    ]);

  it("gives a dead delivery a single attempt: a failure ends it failed, without a schedule or a new exception", async () => {
    const endpoint = await insertEndpoint();
    answers.set(endpoint.path, { status: 503, body: "still down" });
    const { id, eventId } = await insertDelivery(endpoint.id);
    await superuser.query(
      "update webhook_deliveries set status = 'dead', attempt_count = 8, next_attempt_at = null where id = $1",
      [id],
    );
    await retryByHand(id);

    const [report] = await pass();
    expect(report).toMatchObject({ attemptNumber: 9, recorded: true });
    expect(report?.delivery.manual).toBe(true);
    expect(await delivery(id)).toMatchObject({ status: "failed", attempt_count: 9, next_attempt_at: null });
    expect(await exceptionsFor(endpoint.id)).toEqual([]);
    // Same event, same webhook-id as the automatic attempts had.
    expect(received_for(endpoint.path)[0]?.headers["webhook-id"]).toBe(toPublicId("evt", eventId as Uuid));

    // Fixed: the next manual retry succeeds.
    answers.delete(endpoint.path);
    await retryByHand(id);
    await pass();
    expect(await delivery(id)).toMatchObject({ status: "succeeded", attempt_count: 10 });
    expect((await attempts(id)).map((row) => row.attempt_number)).toEqual([9, 10]);
  });

  it("resends a succeeded delivery", async () => {
    const endpoint = await insertEndpoint();
    const { id } = await insertDelivery(endpoint.id);
    await pass();
    await retryByHand(id);
    await pass();
    expect(await delivery(id)).toMatchObject({ status: "succeeded", attempt_count: 2 });
    const [first, second] = received_for(endpoint.path);
    expect(second?.body).toBe(first?.body);
    expect(second?.headers["webhook-id"]).toBe(first?.headers["webhook-id"]);
  });
});

describe("leases", () => {
  it("keeps at most 10 deliveries in flight per endpoint, and frees them when the lease expires", async () => {
    const busy = await insertEndpoint();
    const quiet = await insertEndpoint();
    const event = await insertEvent();
    for (let i = 0; i < 12; i++) await insertDelivery(busy.id);
    await insertDelivery(quiet.id, event);

    const d = dispatcher();
    const claimed = await d.claim(50);
    const count = (endpointId: string) => claimed.filter((item) => item.endpoint.id === endpointId).length;
    expect(count(busy.id)).toBe(10);
    expect(count(quiet.id)).toBe(1);
    // Everything leased: a second worker gets nothing.
    expect(await d.claim(50)).toEqual([]);

    // The worker died. After the 60 s lease, another worker can take them again.
    clock = new Date(clock.getTime() + 60_000);
    const again = await dispatcher().claim(50);
    expect(again.filter((item) => item.endpoint.id === busy.id)).toHaveLength(10);
  });

  it("ignores a slow worker's result once another worker has recorded the attempt", async () => {
    const endpoint = await insertEndpoint();
    const { id } = await insertDelivery(endpoint.id);
    const [slow] = await dispatcher().claim(1);
    clock = new Date(clock.getTime() + 60_000);
    const [fast] = await dispatcher().claim(1);
    if (slow === undefined || fast === undefined) throw new Error("not claimed");
    expect(fast.id).toBe(slow.id);

    expect((await dispatcher().attempt(fast)).recorded).toBe(true);
    expect((await dispatcher().attempt(slow)).recorded).toBe(false);
    expect(await delivery(id)).toMatchObject({ status: "succeeded", attempt_count: 1 });
    expect(await attempts(id)).toHaveLength(1);
  });
});

describe("the worker's dispatcher", () => {
  let app: INestApplication;

  afterAll(async () => {
    await app?.close();
  });

  it("delivers a committed event on its own, signed, and counts it", async () => {
    clock = new Date(); // the worker uses the real clock
    // Events from the tests above were never fanned out (no worker ran): drop them, so the worker
    // sees only this test's event.
    await superuser.query("delete from webhook_fanout_queue");
    const moduleRef = await Test.createTestingModule({
      imports: [
        AppModule.register(testWorkerEnv({ DATABASE_URL_SYSTEM: database.urls.system, ALLOW_HTTP_WEBHOOKS: "true" }), {
          webhooks: true,
        }),
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();

    const endpoint = await insertEndpoint();
    const eventId = await insertEvent("deposit.credited");
    await vi.waitFor(() => expect(received_for(endpoint.path)).toHaveLength(1), { timeout: 10_000, interval: 50 });
    const [sent] = received_for(endpoint.path);
    expect(verifyWebhook({ body: sent?.body ?? "", headers: sent?.headers ?? {}, secrets: [endpoint.secret] }).id).toBe(
      toPublicId("evt", eventId as Uuid),
    );
    const event = verifyWithSdk({
      payload: sent?.body ?? "",
      headers: sent?.headers ?? {},
      secret: endpoint.secret,
    });
    expect(event).toEqual(JSON.parse(sent?.body ?? ""));
    await vi.waitFor(
      async () => {
        const { rows } = await superuser.query<{ status: string }>(
          "select status from webhook_deliveries where event_id = $1",
          [eventId],
        );
        expect(rows).toEqual([{ status: "succeeded" }]);
      },
      { timeout: 5_000, interval: 50 },
    );

    const metrics = await request(app.getHttpServer()).get("/metrics");
    expect(metrics.text).toMatch(
      /^centrava_webhook_delivery_attempts_total\{result="succeeded",service="worker"\} 1$/m,
    );
    expect(metrics.text).toMatch(/^centrava_webhook_deliveries_in_flight\{service="worker"\} 0$/m);
  });
});
