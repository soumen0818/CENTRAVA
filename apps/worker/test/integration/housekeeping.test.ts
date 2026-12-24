// Housekeeping jobs (P6-T07) against a throw-away PostgreSQL: pg-boss installs itself in the pgboss
// schema as centrava_system, and with pg-boss's test clock each job runs when its cron schedule says,
// once per occurrence even with two workers, doing the clean-up due at that time.
import { randomBytes } from "node:crypto";
import { newUuid } from "@centrava/core";
import { createSystemDatabase, runMigrations, type SystemDatabase } from "@centrava/db";
import { closePool, startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import { Test } from "@nestjs/testing";
import pg from "pg";
import { TestClock } from "pg-boss";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { configureApp } from "../../src/bootstrap.js";
import {
  HOUSEKEEPING_JOBS,
  Housekeeping,
  type HousekeepingEvent,
  type HousekeepingJob,
} from "../../src/housekeeping/housekeeping-jobs.js";
import { testWorkerEnv } from "../../src/test-support/env.js";

const MINUTE = 60_000;
/** A Monday, 02:50 UTC: the next hour boundary and 03:17 (the daily job) are both near. */
const START = new Date("2027-03-08T02:50:00.000Z");

/** Moves the test clock a second at a time until `done`, so workers keep polling meanwhile. */
async function tickUntil(clock: TestClock, done: () => boolean, maxSeconds = 300): Promise<void> {
  for (let i = 0; i < maxSeconds && !done(); i++) await clock.tick(1_000);
}

let database: TestDatabase;
let superuser: pg.Pool;
let system: SystemDatabase;
let orgId: string;

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  superuser = new pg.Pool({ connectionString: database.urls.superuser, max: 2 });
  system = createSystemDatabase({ url: database.urls.system, applicationName: "housekeeping-test", max: 4 });
  orgId = newUuid();
  await superuser.query("insert into organizations (id, name, slug) values ($1, 'Acme', $2)", [orgId, `acme-${orgId}`]);
});

afterAll(async () => {
  await system?.close();
  await closePool(superuser);
  await database?.stop();
});

describe("housekeeping jobs", () => {
  it("run on their cron schedules, once per occurrence across two workers", async () => {
    const clock = new TestClock(START);
    const runs: { job: string; at: string }[] = [];
    const events: HousekeepingEvent[] = [];
    // Each job records when it ran (by the test clock) instead of cleaning anything.
    const jobs: HousekeepingJob[] = HOUSEKEEPING_JOBS.map((job) => ({
      ...job,
      run: async (_database, now) => {
        runs.push({ job: job.name, at: now.toISOString() });
        return 0;
      },
    }));
    const workers = [0, 1].map(
      () =>
        new Housekeeping({
          connectionString: database.urls.system,
          database: system,
          jobs,
          clock,
          pollingIntervalSeconds: 10,
          onEvent: (event) => events.push(event),
        }),
    );
    try {
      for (const worker of workers) await worker.start();
      // pg-boss created its tables in pgboss, as centrava_system.
      const { rows } = await superuser.query<{ owner: string }>(
        "select distinct tableowner as owner from pg_tables where schemaname = 'pgboss'",
      );
      expect(rows).toEqual([{ owner: "centrava_system" }]);

      // 02:50 → 03:40 in one move (pg-boss's timers fire at their own times on the way), then a
      // second at a time until the last job has run.
      await clock.tick(50 * MINUTE);
      await tickUntil(clock, () => runs.length >= 8);
      // Let any duplicate show up before checking there is none.
      for (let i = 0; i < 30; i++) await clock.tick(1_000);

      const times = (name: string) =>
        runs
          .filter((run) => run.job === name)
          .map((run) => run.at.slice(11, 16))
          .sort();
      // Each job ran once per occurrence, a little after it (pg-boss checks schedules every few seconds).
      expect(times("housekeeping.webhook-previous-secrets")).toEqual(["03:00", "03:10", "03:20", "03:30", "03:40"]);
      expect(times("housekeeping.idempotency-keys")).toEqual(["03:07"]);
      expect(times("housekeeping.webhook-excerpts")).toEqual(["03:17"]);
      expect(times("housekeeping.webhook-auto-disable")).toEqual(["03:37"]);
      expect(events.filter((event) => event.type !== "completed")).toEqual([]);
    } finally {
      for (const worker of workers) await worker.stop();
    }
  }, 120_000);

  it("does the real clean-up, with the time from the clock", async () => {
    // Another day: pg-boss remembers which occurrences it already sent, so a clock moved back to
    // the first test's times would send nothing.
    const start = new Date(START.getTime() + 86_400_000);
    const clock = new TestClock(start);
    await superuser.query(
      `insert into idempotency_keys (org_id, environment, key, request_fingerprint, method, path, created_at, expires_at)
       values ($1, 'testnet', 'expired', $2, 'POST', '/v1/customers', $3, $4),
              ($1, 'testnet', 'valid', $2, 'POST', '/v1/customers', $3, $5)`,
      [
        orgId,
        randomBytes(32),
        new Date(start.getTime() - 86_400_000),
        new Date(start.getTime() + 5 * MINUTE), // expires before the 03:07 run
        new Date(start.getTime() + 60 * MINUTE), // still valid then
      ],
    );
    const events: HousekeepingEvent[] = [];
    const worker = new Housekeeping({
      connectionString: database.urls.system,
      database: system,
      jobs: HOUSEKEEPING_JOBS.filter((job) => job.name === "housekeeping.idempotency-keys"),
      clock,
      pollingIntervalSeconds: 10,
      onEvent: (event) => events.push(event),
    });
    try {
      await worker.start();
      await clock.tick(18 * MINUTE);
      await tickUntil(clock, () => events.length > 0);
      await vi.waitFor(() => expect(events).toHaveLength(1), { timeout: 10_000, interval: 100 });
      expect(events[0]).toMatchObject({ type: "completed", job: "housekeeping.idempotency-keys", changed: 1 });
      const { rows } = await superuser.query<{ key: string }>("select key from idempotency_keys where org_id = $1", [
        orgId,
      ]);
      expect(rows.map((row) => row.key)).toEqual(["valid"]);
    } finally {
      await worker.stop();
    }
  }, 120_000);

  it("are scheduled by the real worker, which shuts down cleanly", async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        AppModule.register(testWorkerEnv({ DATABASE_URL_SYSTEM: database.urls.system }), { housekeeping: true }),
      ],
    }).compile();
    const app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    try {
      const { rows } = await superuser.query<{ name: string; cron: string; timezone: string }>(
        "select name, cron, timezone from pgboss.schedule where name like 'housekeeping.%' order by name",
      );
      expect(rows).toEqual(
        HOUSEKEEPING_JOBS.map((job) => ({ name: job.name, cron: job.cron, timezone: "UTC" })).sort((a, b) =>
          a.name.localeCompare(b.name),
        ),
      );
    } finally {
      await app.close();
    }
  }, 60_000);
});
