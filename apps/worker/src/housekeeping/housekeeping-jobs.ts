// Housekeeping jobs (P6-T07, ADR-0008): scheduled clean-ups, run by pg-boss.
//
// pg-boss keeps its queue in the `pgboss` schema (made by migration 0031; pg-boss creates and
// upgrades its own tables there on start). A cron schedule creates one job per occurrence however
// many workers run, and one worker takes it (SKIP LOCKED), so each clean-up runs once per tick. A
// job that fails is retried a little later; each clean-up is idempotent, so a repeat is harmless.
// Times are UTC. Times passed to the clean-ups come from pg-boss's clock, so a test clock drives
// both the schedule and what counts as "expired".
import {
  autoDisableFailingEndpoints,
  clearExpiredPreviousSecrets,
  deleteExpiredIdempotencyKeys,
  deleteExpiredSessions,
  pruneWebhookAttemptExcerpts,
  type SystemDatabase,
} from "@centrava/db";
import { type Clock, PgBoss } from "pg-boss";

export const PGBOSS_SCHEMA = "pgboss";

export interface HousekeepingJob {
  readonly name: string;
  /** Cron, UTC. */
  readonly cron: string;
  readonly description: string;
  /** Does the work due at `now`; returns how many rows it changed. */
  run(database: SystemDatabase, now: Date): Promise<number>;
}

export const HOUSEKEEPING_JOBS: readonly HousekeepingJob[] = [
  {
    name: "housekeeping.idempotency-keys",
    cron: "7 * * * *",
    description: "delete idempotency keys older than 24 hours",
    run: (database, now) => deleteExpiredIdempotencyKeys(database, { now }),
  },
  {
    name: "housekeeping.webhook-previous-secrets",
    cron: "*/10 * * * *",
    description: "destroy previous webhook secrets whose rotation overlap has ended",
    run: (database, now) => clearExpiredPreviousSecrets(database, { now }),
  },
  {
    name: "housekeeping.webhook-auto-disable",
    cron: "37 * * * *",
    description: "disable webhook endpoints that failed every delivery for 5 days",
    run: async (database, now) => (await autoDisableFailingEndpoints(database, { now })).length,
  },
  {
    name: "housekeeping.expired-sessions",
    cron: "27 2 * * *",
    description: "delete sign-in sessions and email links that have expired",
    run: (database, now) => deleteExpiredSessions(database, { now }),
  },
  {
    name: "housekeeping.webhook-excerpts",
    cron: "17 3 * * *",
    description: "clear webhook response excerpts older than 90 days",
    run: (database, now) => pruneWebhookAttemptExcerpts(database, { now }),
  },
];

export type HousekeepingEvent =
  | { readonly type: "completed"; readonly job: string; readonly changed: number; readonly durationMs: number }
  | { readonly type: "failed"; readonly job: string; readonly error: unknown; readonly durationMs: number }
  | { readonly type: "error"; readonly error: unknown };

export interface HousekeepingOptions {
  readonly connectionString: string;
  readonly database: SystemDatabase;
  readonly jobs?: readonly HousekeepingJob[];
  readonly onEvent?: (event: HousekeepingEvent) => void;
  /** Injected in tests (pg-boss's TestClock). */
  readonly clock?: Clock;
  /** How often an idle worker looks for jobs. Default 10 s (schedules are per minute at best). */
  readonly pollingIntervalSeconds?: number;
}

export class Housekeeping {
  readonly #options: HousekeepingOptions;
  readonly #boss: PgBoss;

  constructor(options: HousekeepingOptions) {
    this.#options = options;
    this.#boss = new PgBoss({
      connectionString: options.connectionString,
      application_name: "centrava-worker-jobs",
      schema: PGBOSS_SCHEMA,
      max: 3,
      // The schema exists (migration 0031); centrava_system may create objects in it only.
      createSchema: false,
      migrate: true,
      ...(options.clock === undefined ? {} : { clock: options.clock }),
    });
    // An EventEmitter without an `error` listener would crash the process on pg-boss's first error.
    this.#boss.on("error", (error) => options.onEvent?.({ type: "error", error }));
  }

  get boss(): PgBoss {
    return this.#boss;
  }

  async start(): Promise<void> {
    const options = this.#options;
    await this.#boss.start();
    for (const job of options.jobs ?? HOUSEKEEPING_JOBS) {
      await this.#boss.createQueue(job.name, {
        policy: "singleton", // one at a time: a slow run is not overlapped by the next tick
        retryLimit: 3,
        retryDelay: 60,
        retryBackoff: true,
        expireInSeconds: 15 * 60,
      });
      await this.#boss.schedule(job.name, job.cron, null, { tz: "UTC" });
      await this.#boss.work(job.name, { pollingIntervalSeconds: options.pollingIntervalSeconds ?? 10 }, async () => {
        const clock = options.clock;
        const started = performance.now();
        const elapsed = () => Math.round(performance.now() - started);
        try {
          const changed = await job.run(options.database, new Date(clock === undefined ? Date.now() : clock.now()));
          options.onEvent?.({ type: "completed", job: job.name, changed, durationMs: elapsed() });
        } catch (error) {
          options.onEvent?.({ type: "failed", job: job.name, error, durationMs: elapsed() });
          throw error; // pg-boss retries it
        }
      });
    }
  }

  /** Stops taking jobs and waits (up to 30 s) for the running ones. */
  async stop(): Promise<void> {
    await this.#boss.stop({ graceful: true, timeout: 30_000 });
  }
}
