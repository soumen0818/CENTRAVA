// Housekeeping (P6-T07) against a real PostgreSQL, as centrava_system: each clean-up changes exactly
// what is due at `now` (a fixed test time), leaves everything else alone, and finds nothing more to
// do when repeated. Also: the pgboss schema is usable by centrava_system only.
import { randomBytes } from "node:crypto";
import { newUuid } from "@centrava/core";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  autoDisableFailingEndpoints,
  clearExpiredPreviousSecrets,
  deleteExpiredIdempotencyKeys,
  deleteExpiredSessions,
  pruneWebhookAttemptExcerpts,
} from "../../src/housekeeping.js";
import { runMigrations } from "../../src/migrate.js";
import { createSystemDatabase, type SystemDatabase } from "../../src/tenant.js";
import { DENIED } from "../support/errors.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";

const DAY = 86_400_000;
const NOW = new Date("2027-03-10T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);

let database: TestDatabase;
let superuser: pg.Pool;
let system: SystemDatabase;
let orgId: string;

async function endpoint(options: { status?: string; previousUntil?: Date } = {}): Promise<string> {
  const id = newUuid();
  await superuser.query(
    `insert into webhook_endpoints (id, org_id, environment, url, event_types, status, secret_ciphertext,
       previous_secret_ciphertext, previous_secret_expires_at, created_by, created_at, updated_at)
     values ($1, $2, 'testnet', $3, '{}', $4, $5, $6, $7, $8, $9, $9)`,
    [
      id,
      orgId,
      `https://merchant.example/hooks/${id}?token=secret-path`,
      options.status ?? "enabled",
      randomBytes(60),
      options.previousUntil === undefined ? null : randomBytes(60),
      options.previousUntil ?? null,
      newUuid(),
      ago(60 * DAY),
    ],
  );
  return id;
}

/** A delivery to the endpoint with attempts at the given ages and statuses (null = no response). */
async function attempts(endpointId: string, tries: { age: number; status: number | null; excerpt?: string }[]) {
  const eventId = newUuid();
  await superuser.query(
    `insert into outbox_events (id, org_id, environment, type, event_key, api_version, payload, created_at)
     values ($1, $2, 'testnet', 'deposit.credited', $3, '2026-12-15', '{"object":{}}', $4)`,
    [eventId, orgId, `deposit.credited:${eventId}`, ago(40 * DAY)],
  );
  const deliveryId = newUuid();
  await superuser.query(
    `insert into webhook_deliveries (id, org_id, environment, event_id, endpoint_id, status, attempt_count, created_at)
     values ($1, $2, 'testnet', $3, $4, 'failed', $5, $6)`,
    [deliveryId, orgId, eventId, endpointId, tries.length, ago(40 * DAY)],
  );
  const ids: string[] = [];
  for (const [index, attempt] of tries.entries()) {
    const id = newUuid();
    ids.push(id);
    await superuser.query(
      `insert into webhook_attempts (id, org_id, environment, delivery_id, attempt_number, attempted_at, duration_ms,
         response_status, response_body_excerpt, error_code)
       values ($1, $2, 'testnet', $3, $4, $5, 10, $6, $7, $8)`,
      [
        id,
        orgId,
        deliveryId,
        index + 1,
        ago(attempt.age),
        attempt.status,
        attempt.excerpt ?? null,
        attempt.status === null ? "timeout" : null,
      ],
    );
  }
  return ids;
}

async function statusOf(endpointId: string): Promise<string | undefined> {
  const { rows } = await superuser.query<{ status: string }>("select status from webhook_endpoints where id = $1", [
    endpointId,
  ]);
  return rows[0]?.status;
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  superuser = new pg.Pool({ connectionString: database.urls.superuser, max: 2 });
  system = createSystemDatabase({ url: database.urls.system, applicationName: "housekeeping-test", max: 2 });
});

beforeEach(async () => {
  orgId = newUuid();
  await superuser.query("insert into organizations (id, name, slug) values ($1, 'Acme', $2)", [orgId, `acme-${orgId}`]);
});

afterAll(async () => {
  await system?.close();
  await superuser?.end();
  await database?.stop();
});

describe("idempotency key expiry", () => {
  it("deletes expired keys only, in batches, and nothing on a repeat", async () => {
    const insert = (key: string, expiresAt: Date) =>
      superuser.query(
        `insert into idempotency_keys (org_id, environment, key, request_fingerprint, method, path, created_at, expires_at)
         values ($1, 'testnet', $2, $3, 'POST', '/v1/customers', $4, $5)`,
        [orgId, key, randomBytes(32), new Date(expiresAt.getTime() - DAY), expiresAt],
      );
    for (let i = 0; i < 5; i++) await insert(`expired-${i}`, ago(60_000 + i));
    await insert("exactly-now", NOW);
    await insert("still-valid", new Date(NOW.getTime() + 1));

    expect(await deleteExpiredIdempotencyKeys(system, { now: NOW, batchSize: 2 })).toBe(6);
    const { rows } = await superuser.query<{ key: string }>("select key from idempotency_keys where org_id = $1", [
      orgId,
    ]);
    expect(rows.map((row) => row.key)).toEqual(["still-valid"]);
    expect(await deleteExpiredIdempotencyKeys(system, { now: NOW })).toBe(0);
  });
});

describe("webhook excerpt pruning", () => {
  it("clears excerpts older than 90 days and keeps the attempts", async () => {
    const id = await endpoint();
    const [old, edge, fresh] = await attempts(id, [
      { age: 91 * DAY, status: 503, excerpt: "old" },
      { age: 90 * DAY, status: 503, excerpt: "exactly 90 days" },
      { age: 10 * DAY, status: 503, excerpt: "fresh" },
    ]);
    expect(await pruneWebhookAttemptExcerpts(system, { now: NOW, batchSize: 1 })).toBe(1);
    const { rows } = await superuser.query<{ id: string; response_body_excerpt: string | null }>(
      "select id, response_body_excerpt from webhook_attempts where id = any($1)",
      [[old, edge, fresh]],
    );
    const excerpt = (attemptId: string | undefined) => rows.find((row) => row.id === attemptId)?.response_body_excerpt;
    expect(rows).toHaveLength(3);
    expect(excerpt(old)).toBeNull();
    expect(excerpt(edge)).toBe("exactly 90 days");
    expect(excerpt(fresh)).toBe("fresh");
    expect(await pruneWebhookAttemptExcerpts(system, { now: NOW })).toBe(0);
  });
});

describe("expired previous secrets", () => {
  it("destroys the previous secret once its overlap has ended", async () => {
    const ended = await endpoint({ previousUntil: ago(1) });
    const endsNow = await endpoint({ previousUntil: NOW });
    const running = await endpoint({ previousUntil: new Date(NOW.getTime() + 3_600_000) });
    const single = await endpoint();
    expect(await clearExpiredPreviousSecrets(system, { now: NOW })).toBe(2);
    const { rows } = await superuser.query<{ id: string; previous: Buffer | null; until: Date | null }>(
      `select id, previous_secret_ciphertext as previous, previous_secret_expires_at as until
       from webhook_endpoints where id = any($1)`,
      [[ended, endsNow, running, single]],
    );
    const of = (id: string) => rows.find((row) => row.id === id);
    expect(of(ended)).toMatchObject({ previous: null, until: null });
    expect(of(endsNow)).toMatchObject({ previous: null, until: null });
    expect(of(running)?.previous).not.toBeNull();
    expect(await clearExpiredPreviousSecrets(system, { now: NOW })).toBe(0);
  });
});

describe("the auto-disable sweep", () => {
  it("disables an endpoint that failed every attempt for 5 days, and tells the organization", async () => {
    const failing = await endpoint();
    await attempts(failing, [
      { age: 7 * DAY, status: 200 },
      { age: 5 * DAY + 60_000, status: 503 },
      { age: 3 * DAY, status: null },
      { age: 2 * 3_600_000, status: 500 },
    ]);
    const disabled = await autoDisableFailingEndpoints(system, { now: NOW });
    expect(disabled).toEqual([{ id: failing, orgId, environment: "testnet" }]);
    expect(await statusOf(failing)).toBe("auto_disabled");

    const { rows } = await superuser.query<{
      id: string;
      type: string;
      title: string;
      details: Record<string, unknown>;
    }>("select id, type, title, details from exceptions where subject_type = 'webhook_endpoint' and subject_id = $1", [
      failing,
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: "webhook_endpoint_disabled" });
    expect(rows[0]?.details).toMatchObject({
      reason: "failing_for_days",
      host: "merchant.example",
      failed_attempts: 3,
      failing_since: ago(5 * DAY + 60_000).toISOString(),
    });
    expect(JSON.stringify(rows[0])).not.toContain("secret-path");
    const events = await superuser.query("select 1 from outbox_events where event_key = $1", [
      `exception.opened:${rows[0]?.id}`,
    ]);
    expect(events.rows).toHaveLength(1);

    // A repeat changes nothing.
    expect(await autoDisableFailingEndpoints(system, { now: NOW })).toEqual([]);
  });

  it("leaves endpoints alone that succeeded lately, failed for less than 5 days, or are no longer tried", async () => {
    const recovered = await endpoint();
    await attempts(recovered, [
      { age: 6 * DAY, status: 503 },
      { age: 1 * DAY, status: 204 },
      { age: 3_600_000, status: 503 },
    ]);
    const young = await endpoint();
    await attempts(young, [
      { age: 8 * DAY, status: 200 },
      { age: 4 * DAY, status: 503 },
      { age: 3_600_000, status: 503 },
    ]);
    const quiet = await endpoint();
    await attempts(quiet, [
      { age: 9 * DAY, status: 503 },
      { age: 2 * DAY, status: 503 },
    ]);
    const paused = await endpoint({ status: "disabled" });
    await attempts(paused, [
      { age: 6 * DAY, status: 503 },
      { age: 3_600_000, status: 503 },
    ]);
    const idle = await endpoint();

    expect(await autoDisableFailingEndpoints(system, { now: NOW })).toEqual([]);
    for (const id of [recovered, young, quiet, idle]) expect(await statusOf(id)).toBe("enabled");
    expect(await statusOf(paused)).toBe("disabled");
  });

  it("gives an endpoint that was switched on again its 5 days, whatever happened before", async () => {
    const again = await endpoint();
    await attempts(again, [
      { age: 8 * DAY, status: 503 },
      { age: 3 * 3_600_000, status: 503 },
    ]);
    // Switched on (or corrected) an hour ago; nothing was sent since.
    await superuser.query("update webhook_endpoints set updated_at = $2 where id = $1", [again, ago(3_600_000)]);
    expect(await autoDisableFailingEndpoints(system, { now: NOW })).toEqual([]);
    expect(await statusOf(again)).toBe("enabled");
  });

  it("disables an endpoint that never succeeded within the 30 days it looks at", async () => {
    const never = await endpoint();
    await attempts(never, [
      { age: 40 * DAY, status: 200 }, // outside the window
      { age: 29 * DAY, status: 503 },
      { age: 600_000, status: 503 },
    ]);
    expect((await autoDisableFailingEndpoints(system, { now: NOW })).map((row) => row.id)).toEqual([never]);
  });
});

describe("deleteExpiredSessions", () => {
  it("deletes what has expired, keeps the rest, and never sees a token", async () => {
    const userId = newUuid();
    await superuser.query("insert into users (id, name, email) values ($1, 'A person', $2)", [
      userId,
      `${userId}@example.com`,
    ]);
    const ids = { ended: newUuid(), endsNow: newUuid(), active: newUuid() };
    const ends = { ended: ago(DAY), endsNow: NOW, active: ago(-DAY) };
    for (const name of ["ended", "endsNow", "active"] as const) {
      await superuser.query(
        "insert into sessions (id, token, user_id, expires_at, ip_address, created_at) values ($1, $2, $3, $4, '192.0.2.1', $5)",
        [ids[name], `token-${ids[name]}`, userId, ends[name], ago(5 * DAY)],
      );
      await superuser.query("insert into verifications (id, identifier, value, expires_at) values ($1, $2, 'v', $3)", [
        ids[name],
        `reset-password:${ids[name]}`,
        ends[name],
      ]);
    }
    // One row per batch: several short transactions.
    expect(await deleteExpiredSessions(system, { now: NOW, batchSize: 1 })).toBe(4);
    for (const table of ["sessions", "verifications"]) {
      const { rows } = await superuser.query<{ id: string }>(`select id from ${table}`);
      expect(rows).toEqual([{ id: ids.active }]);
    }
    expect(await deleteExpiredSessions(system, { now: NOW })).toBe(0);

    const systemPool = new pg.Pool({ connectionString: database.urls.system, max: 1 });
    try {
      for (const query of [
        "select token from sessions",
        "select ip_address from sessions",
        "select value from verifications",
        "update sessions set expires_at = now()",
        "select id from users",
      ]) {
        await expect(systemPool.query(query)).rejects.toMatchObject({ code: DENIED });
      }
    } finally {
      await systemPool.end();
    }
  });
});

describe("the pgboss schema", () => {
  it("lets centrava_system create objects there, and nobody else", async () => {
    const systemPool = new pg.Pool({ connectionString: database.urls.system, max: 1 });
    const appPool = new pg.Pool({ connectionString: database.urls.app, max: 1 });
    try {
      await systemPool.query("create table pgboss.zz_probe (id int)");
      await systemPool.query("drop table pgboss.zz_probe");
      await expect(appPool.query("create table pgboss.zz_probe (id int)")).rejects.toMatchObject({ code: DENIED });
      await expect(systemPool.query("create table public.zz_probe (id int)")).rejects.toMatchObject({ code: DENIED });
    } finally {
      await systemPool.end();
      await appPool.end();
    }
  });
});
