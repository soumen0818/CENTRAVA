// Housekeeping (P6-T07, data-model.md §6, webhooks.md §5): the worker's scheduled clean-ups. Each
// runs as centrava_system, takes `now` from the caller (the tests use a fake clock) and is safe to
// run twice or on two workers at once: every change is "set X where it is still due", so a repeat
// finds nothing left to do. Large clean-ups go in batches, each in its own short transaction, so no
// statement holds locks for long.
import { toPublicId, type Uuid } from "@centrava/core";
import { sql } from "drizzle-orm";
import { announceException, openException } from "./exceptions.js";
import type { Environment, SystemDatabase } from "./tenant.js";

/** How long a webhook response excerpt is kept (data-model.md §6). */
export const EXCERPT_RETENTION_DAYS = 90;
/** An enabled endpoint that failed every attempt for this long is disabled (webhooks.md §5). */
export const AUTO_DISABLE_AFTER_DAYS = 5;
const DAY_MS = 86_400_000;
const DEFAULT_BATCH = 1_000;

async function inBatches(run: () => Promise<number>, batchSize: number): Promise<number> {
  let total = 0;
  for (;;) {
    const changed = await run();
    total += changed;
    if (changed < batchSize) return total;
  }
}

/**
 * Deletes idempotency keys whose 24 hours are over. Returns how many. No row lock first (that would
 * need UPDATE, which centrava_system does not have here): if the API reuses an expired key at the
 * same moment, the reused row is a new row version with another ctid, so this skips it.
 */
export function deleteExpiredIdempotencyKeys(
  database: SystemDatabase,
  options: { now: Date; batchSize?: number },
): Promise<number> {
  const batchSize = options.batchSize ?? DEFAULT_BATCH;
  return inBatches(
    () =>
      database.systemTx(async (tx) => {
        const result = await tx.execute(sql`
          DELETE FROM idempotency_keys
          WHERE ctid IN (
            SELECT ctid FROM idempotency_keys
            WHERE expires_at <= ${options.now.toISOString()}::timestamptz
            LIMIT ${batchSize}
          )
        `);
        return result.rowCount ?? 0;
      }),
    batchSize,
  );
}

/**
 * Deletes sign-in sessions, and links for verification and password reset, that have expired. Better
 * Auth deletes one only when it is used again, so without this an abandoned session would keep its IP
 * address and browser for ever. centrava_system sees nothing of these rows but their ID and end
 * (migration 0040).
 */
export async function deleteExpiredSessions(
  database: SystemDatabase,
  options: { now: Date; batchSize?: number },
): Promise<number> {
  const batchSize = options.batchSize ?? DEFAULT_BATCH;
  const now = options.now.toISOString();
  let total = 0;
  for (const table of [sql`sessions`, sql`verifications`]) {
    total += await inBatches(
      () =>
        database.systemTx(async (tx) => {
          // The end is checked again on the row itself: a session in use may have been extended meanwhile.
          const result = await tx.execute(sql`
            DELETE FROM ${table}
            WHERE expires_at <= ${now}::timestamptz AND id IN (
              SELECT id FROM ${table} WHERE expires_at <= ${now}::timestamptz LIMIT ${batchSize}
            )
          `);
          return result.rowCount ?? 0;
        }),
      batchSize,
    );
  }
  return total;
}

/** Clears response excerpts of attempts older than 90 days (the attempt itself is kept). */
export function pruneWebhookAttemptExcerpts(
  database: SystemDatabase,
  options: { now: Date; batchSize?: number },
): Promise<number> {
  const batchSize = options.batchSize ?? DEFAULT_BATCH;
  const cutoff = new Date(options.now.getTime() - EXCERPT_RETENTION_DAYS * DAY_MS);
  return inBatches(
    () =>
      database.systemTx(async (tx) => {
        const result = await tx.execute(sql`
          UPDATE webhook_attempts SET response_body_excerpt = NULL
          WHERE id IN (
            SELECT id FROM webhook_attempts
            WHERE attempted_at < ${cutoff.toISOString()}::timestamptz AND response_body_excerpt IS NOT NULL
            LIMIT ${batchSize}
            FOR UPDATE SKIP LOCKED
          )
        `);
        return result.rowCount ?? 0;
      }),
    batchSize,
  );
}

/**
 * Destroys the previous signing secret of endpoints whose rotation overlap has ended. It no longer
 * signs anything (the dispatcher checks the expiry), so keeping its ciphertext only adds risk.
 */
export async function clearExpiredPreviousSecrets(database: SystemDatabase, options: { now: Date }): Promise<number> {
  return database.systemTx(async (tx) => {
    const result = await tx.execute(sql`
      UPDATE webhook_endpoints
      SET previous_secret_ciphertext = NULL, previous_secret_expires_at = NULL
      WHERE previous_secret_expires_at <= ${options.now.toISOString()}::timestamptz
    `);
    return result.rowCount ?? 0;
  });
}

/**
 * Disables enabled endpoints that have failed every attempt for 5 days: no 2xx since their first
 * failure at least 5 days ago, and still being tried (an attempt in the last day). Each one gets a
 * `webhook_endpoint_disabled` exception, announced as `exception.opened`. Its deliveries stay as they
 * are and resume when someone enables it again.
 *
 * Only the last 30 days of attempts are read: an endpoint whose last success is older than that has
 * been failing for far longer than 5 days anyway. Attempts from before the endpoint was last changed do
 * not count: somebody who corrects its URL or switches it on again gets the full 5 days, instead of
 * finding it disabled again an hour later.
 */
export async function autoDisableFailingEndpoints(
  database: SystemDatabase,
  options: { now: Date },
): Promise<{ id: string; orgId: string; environment: Environment }[]> {
  const now = options.now.getTime();
  const windowStart = new Date(now - 30 * DAY_MS).toISOString();
  const failingSince = new Date(now - AUTO_DISABLE_AFTER_DAYS * DAY_MS).toISOString();
  const recent = new Date(now - DAY_MS).toISOString();

  return database.systemTx(async (tx) => {
    const disabled = await tx.execute<{
      id: string;
      org_id: string;
      environment: Environment;
      url: string;
      first_failure: Date | string;
      attempts: number;
    }>(sql`
      WITH recent_attempts AS (
        SELECT d.endpoint_id, a.attempted_at,
          (a.response_status BETWEEN 200 AND 299) IS TRUE AS ok
        FROM webhook_attempts a
        JOIN webhook_deliveries d ON d.id = a.delivery_id
        JOIN webhook_endpoints e ON e.id = d.endpoint_id AND e.status = 'enabled'
        WHERE a.attempted_at >= ${windowStart}::timestamptz AND a.attempted_at >= e.updated_at
      ),
      last_success AS (
        SELECT endpoint_id, max(attempted_at) FILTER (WHERE ok) AS at FROM recent_attempts GROUP BY endpoint_id
      ),
      streaks AS (
        SELECT r.endpoint_id, min(r.attempted_at) AS first_failure, max(r.attempted_at) AS last_attempt,
          count(*)::int AS attempts
        FROM recent_attempts r JOIN last_success s ON s.endpoint_id = r.endpoint_id
        WHERE NOT r.ok AND (s.at IS NULL OR r.attempted_at > s.at)
        GROUP BY r.endpoint_id
      )
      UPDATE webhook_endpoints w
      SET status = 'auto_disabled', updated_at = ${options.now.toISOString()}::timestamptz
      FROM streaks s
      WHERE w.id = s.endpoint_id AND w.status = 'enabled'
        AND s.first_failure <= ${failingSince}::timestamptz
        AND s.last_attempt >= ${recent}::timestamptz
      RETURNING w.id, w.org_id, w.environment, w.url, s.first_failure, s.attempts
    `);

    for (const row of disabled.rows) {
      const host = hostOf(row.url);
      const toOpen = {
        orgId: row.org_id,
        environment: row.environment,
        type: "webhook_endpoint_disabled" as const,
        severity: "warning" as const,
        title: `Webhook endpoint at ${host} failed every delivery for ${AUTO_DISABLE_AFTER_DAYS} days and was disabled; enable it again once it is fixed`,
        details: {
          endpoint: toPublicId("we", row.id as Uuid),
          host,
          reason: "failing_for_days",
          failing_since: new Date(row.first_failure).toISOString(),
          failed_attempts: row.attempts,
        },
        dedupeKey: `webhook_endpoint_disabled:${row.id}`,
        subject: { type: "webhook_endpoint", id: row.id },
      };
      const exception = await openException(tx, toOpen);
      await announceException(tx, exception, toOpen);
    }
    return disabled.rows.map((row) => ({ id: row.id, orgId: row.org_id, environment: row.environment }));
  });
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "an invalid URL";
  }
}
