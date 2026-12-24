// Webhook fan-out (P6-T04, webhooks.md §1): outbox events → one delivery per matching endpoint.
//
// Every outbox event is queued by a trigger in its own transaction (migration 0028). The worker
// claims a batch of queued events (FOR UPDATE SKIP LOCKED, so several workers never take the same
// row), inserts their deliveries and deletes the queue rows, all in one statement and transaction:
// either the deliveries exist and the event has left the queue, or neither. The unique key on
// (event_id, endpoint_id) makes each event reach each endpoint at most once, even if a row were
// ever processed twice.
//
// Which endpoints: enabled ones of the event's organization and environment, created no later than
// the event (an endpoint does not receive what happened before it existed), whose event types
// include the event's type (an empty list means every type). A `webhook.ping` goes only to the
// endpoint it names, if that endpoint is still enabled. Disabled, auto-disabled and archived
// endpoints receive nothing: events are not saved up for them.
import { sql } from "drizzle-orm";
import type { SystemDatabase } from "./tenant.js";

/** The trigger's wake-up channel (a hint only: the worker also polls). */
export const WEBHOOK_FANOUT_CHANNEL = "webhook_fanout";

export const DEFAULT_FANOUT_BATCH_SIZE = 100;

export interface FanOutResult {
  /** Events taken off the queue. */
  readonly events: number;
  /** Deliveries created for them (0 for an event no endpoint subscribes to). */
  readonly deliveries: number;
  /** True when the queue had fewer events than a batch: nothing is waiting. */
  readonly idle: boolean;
}

/** Fans out one batch of queued events. Call again while the result is not idle. */
export async function fanOutPendingEvents(
  database: SystemDatabase,
  options: { batchSize?: number } = {},
): Promise<FanOutResult> {
  const batchSize = options.batchSize ?? DEFAULT_FANOUT_BATCH_SIZE;
  if (!Number.isInteger(batchSize) || batchSize < 1) throw new RangeError("batchSize must be a positive integer");
  return database.systemTx(async (tx) => {
    const result = await tx.execute<{ events: number; deliveries: number }>(sql`
      WITH claimed AS (
        SELECT event_id FROM webhook_fanout_queue
        ORDER BY event_id
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED
      ),
      events AS (
        SELECT e.id, e.org_id, e.environment, e.type, e.endpoint_id, e.created_at
        FROM outbox_events e
        JOIN claimed c ON c.event_id = e.id
      ),
      inserted AS (
        INSERT INTO webhook_deliveries (id, org_id, environment, event_id, endpoint_id, status, attempt_count, next_attempt_at)
        SELECT uuidv7(), e.org_id, e.environment, e.id, w.id, 'pending', 0, now()
        FROM events e
        JOIN webhook_endpoints w ON w.org_id = e.org_id AND w.environment = e.environment
        WHERE w.status = 'enabled'
          AND w.created_at <= e.created_at
          AND CASE
            WHEN e.endpoint_id IS NOT NULL THEN w.id = e.endpoint_id
            ELSE cardinality(w.event_types) = 0 OR e.type = ANY (w.event_types)
          END
        ORDER BY e.id, w.id
        ON CONFLICT (event_id, endpoint_id) DO NOTHING
        RETURNING 1
      ),
      dequeued AS (
        DELETE FROM webhook_fanout_queue q USING claimed c
        WHERE q.event_id = c.event_id
        RETURNING 1
      )
      SELECT (SELECT count(*) FROM dequeued)::int AS events, (SELECT count(*) FROM inserted)::int AS deliveries
    `);
    const row = result.rows[0] ?? { events: 0, deliveries: 0 };
    return { events: row.events, deliveries: row.deliveries, idle: row.events < batchSize };
  });
}

/** Events still waiting to be fanned out, and how long the oldest has waited (for metrics). */
export async function fanOutBacklog(database: SystemDatabase): Promise<{ events: number; oldestAgeSeconds: number }> {
  return database.systemTx(async (tx) => {
    const result = await tx.execute<{ events: number; oldest_age_seconds: number | null }>(sql`
      SELECT count(*)::int AS events,
        extract(epoch FROM now() - min(created_at))::float8 AS oldest_age_seconds
      FROM webhook_fanout_queue
    `);
    const row = result.rows[0];
    return { events: row?.events ?? 0, oldestAgeSeconds: row?.oldest_age_seconds ?? 0 };
  });
}
