// The webhook delivery log and manual retries, for the API (P6-T06, webhooks.md §5). Every function
// runs inside `tenantTx` as centrava_app, so row-level security limits each statement to the
// principal's organization and environment. centrava_app may change a delivery's status and
// next_attempt_at only (migration 0009); attempts are written by the worker alone.
//
// A manual retry of a finished delivery (`succeeded`, `failed`, `dead`) puts it back to `pending`,
// due now. Since the worker records every attempt with a status other than `pending`, "pending with
// at least one attempt" means exactly "retried by hand": the dispatcher gives it one attempt, without
// automatic retries. A `failed_retrying` delivery is only brought forward and keeps its schedule.
import { and, asc, desc, eq, gte, inArray, lt, type SQL, sql } from "drizzle-orm";
import { outboxEvents, webhookAttempts, webhookDeliveries } from "./schema/index.js";
import type { Environment, Tx } from "./tenant.js";

export type WebhookDeliveryStatus = (typeof webhookDeliveries.$inferSelect)["status"];

export interface WebhookDeliveryRecord {
  id: string;
  environment: Environment;
  endpointId: string;
  eventId: string;
  eventType: string;
  status: WebhookDeliveryStatus;
  attemptCount: number;
  nextAttemptAt: Date | null;
  lastAttemptAt: Date | null;
  createdAt: Date;
}

export interface WebhookAttemptRecord {
  attemptNumber: number;
  attemptedAt: Date;
  durationMs: number;
  responseStatus: number | null;
  responseBodyExcerpt: string | null;
  errorCode: string | null;
}

const DELIVERY = {
  id: webhookDeliveries.id,
  environment: webhookDeliveries.environment,
  endpointId: webhookDeliveries.endpointId,
  eventId: webhookDeliveries.eventId,
  eventType: outboxEvents.type,
  status: webhookDeliveries.status,
  attemptCount: webhookDeliveries.attemptCount,
  nextAttemptAt: webhookDeliveries.nextAttemptAt,
  lastAttemptAt: webhookDeliveries.lastAttemptAt,
  createdAt: webhookDeliveries.createdAt,
};

function selectDeliveries(tx: Tx) {
  return tx
    .select(DELIVERY)
    .from(webhookDeliveries)
    .innerJoin(outboxEvents, eq(outboxEvents.id, webhookDeliveries.eventId));
}

/** A page of the tenant's deliveries, newest first (UUIDv7 IDs are time-ordered). */
export async function listWebhookDeliveries(
  tx: Tx,
  filters: {
    limit: number;
    startingAfter?: string | undefined;
    endpointId?: string | undefined;
    eventId?: string | undefined;
    /** Only the events of this deposit. */
    depositId?: string | undefined;
    /** Only the events of this outflow. */
    outflowId?: string | undefined;
    statuses?: readonly WebhookDeliveryStatus[] | undefined;
    createdGte?: Date | undefined;
    createdLt?: Date | undefined;
  },
): Promise<{ deliveries: WebhookDeliveryRecord[]; hasMore: boolean }> {
  const conditions: (SQL | undefined)[] = [
    filters.startingAfter === undefined ? undefined : lt(webhookDeliveries.id, filters.startingAfter),
    filters.endpointId === undefined ? undefined : eq(webhookDeliveries.endpointId, filters.endpointId),
    filters.eventId === undefined ? undefined : eq(webhookDeliveries.eventId, filters.eventId),
    filters.depositId === undefined
      ? undefined
      : inArray(outboxEvents.eventKey, [
          `deposit.credited:${filters.depositId}`,
          `deposit.unmatched:${filters.depositId}`,
        ]),
    filters.outflowId === undefined ? undefined : eq(outboxEvents.eventKey, `outflow.detected:${filters.outflowId}`),
    filters.statuses === undefined || filters.statuses.length === 0
      ? undefined
      : inArray(webhookDeliveries.status, [...filters.statuses]),
    filters.createdGte === undefined ? undefined : gte(webhookDeliveries.createdAt, filters.createdGte),
    filters.createdLt === undefined ? undefined : lt(webhookDeliveries.createdAt, filters.createdLt),
  ];
  const rows = await selectDeliveries(tx)
    .where(and(...conditions))
    .orderBy(desc(webhookDeliveries.id))
    .limit(filters.limit + 1);
  return { deliveries: rows.slice(0, filters.limit), hasMore: rows.length > filters.limit };
}

/** One delivery of the tenant; `lock` holds its row until the transaction ends. */
export async function findWebhookDelivery(
  tx: Tx,
  id: string,
  options: { lock?: boolean } = {},
): Promise<WebhookDeliveryRecord | undefined> {
  const query = selectDeliveries(tx).where(eq(webhookDeliveries.id, id)).limit(1);
  const [row] = options.lock === true ? await query.for("update", { of: webhookDeliveries }) : await query;
  return row;
}

/** A delivery's attempts, oldest first. */
export async function listWebhookAttempts(tx: Tx, deliveryId: string): Promise<WebhookAttemptRecord[]> {
  return tx
    .select({
      attemptNumber: webhookAttempts.attemptNumber,
      attemptedAt: webhookAttempts.attemptedAt,
      durationMs: webhookAttempts.durationMs,
      responseStatus: webhookAttempts.responseStatus,
      responseBodyExcerpt: webhookAttempts.responseBodyExcerpt,
      errorCode: webhookAttempts.errorCode,
    })
    .from(webhookAttempts)
    .where(eq(webhookAttempts.deliveryId, deliveryId))
    .orderBy(asc(webhookAttempts.attemptNumber));
}

/**
 * Queues one delivery again (see the file comment). Returns its status before and the delivery
 * after, or undefined when there is no such delivery. A `pending` delivery is left as it is.
 */
export async function retryWebhookDelivery(
  tx: Tx,
  id: string,
): Promise<{ before: WebhookDeliveryStatus; delivery: WebhookDeliveryRecord } | undefined> {
  const current = await findWebhookDelivery(tx, id, { lock: true });
  if (current === undefined) return undefined;
  if (current.status === "pending") return { before: current.status, delivery: current };
  await tx
    .update(webhookDeliveries)
    .set({
      status: current.status === "failed_retrying" ? "failed_retrying" : "pending",
      nextAttemptAt: sql`now()`,
    })
    .where(eq(webhookDeliveries.id, id));
  const after = await findWebhookDelivery(tx, id);
  if (after === undefined) throw new Error("retried webhook delivery vanished");
  return { before: current.status, delivery: after };
}

/**
 * Queues the endpoint's `failed` / `dead` deliveries created in [createdGte, createdLt), oldest
 * first, at most `limit`. Returns how many were queued and whether more matched.
 */
export async function retryWebhookEndpointDeliveries(
  tx: Tx,
  endpointId: string,
  options: {
    statuses: readonly ("failed" | "dead")[];
    createdGte: Date;
    createdLt: Date;
    limit: number;
  },
): Promise<{ retried: number; hasMore: boolean }> {
  const result = await tx.execute<{ retried: number; matched: number }>(sql`
    WITH matched AS (
      SELECT id FROM webhook_deliveries
      WHERE endpoint_id = ${endpointId}
        AND status IN (${sql.join(
          options.statuses.map((status) => sql`${status}::webhook_delivery_status`),
          sql`, `,
        )})
        AND created_at >= ${options.createdGte.toISOString()}::timestamptz
        AND created_at < ${options.createdLt.toISOString()}::timestamptz
      ORDER BY id
      LIMIT ${options.limit + 1}
      FOR UPDATE
    ),
    chosen AS (SELECT id FROM matched ORDER BY id LIMIT ${options.limit}),
    updated AS (
      UPDATE webhook_deliveries d
      SET status = 'pending', next_attempt_at = now()
      FROM chosen
      WHERE d.id = chosen.id
      RETURNING d.id
    )
    SELECT (SELECT count(*) FROM updated)::int AS retried, (SELECT count(*) FROM matched)::int AS matched
  `);
  const row = result.rows[0];
  return { retried: row?.retried ?? 0, hasMore: (row?.matched ?? 0) > options.limit };
}
