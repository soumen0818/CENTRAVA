// Webhook dispatch, database side (P6-T05, webhooks.md §5). The worker's dispatcher:
//
// 1. claims due deliveries (`claimDueDeliveries`): a lease (`locked_until`) per delivery, so no
//    other worker sends it meanwhile, and at most `maxInFlightPerEndpoint` leased deliveries per
//    endpoint. Claims are made one at a time (a transaction-scoped advisory lock), which keeps the
//    per-endpoint limit exact across workers; a claim takes milliseconds. The HTTP request happens
//    after this transaction, never inside one.
// 2. sends the request, then records the attempt (`recordDeliveryAttempt`): the attempt row, the
//    delivery's new status and schedule, and, when needed, the endpoint auto-disabled (410 Gone) and
//    an exception, all in one transaction. A worker whose lease ran out and whose delivery another
//    worker already recorded changes nothing (the update matches the attempt count it claimed).
//
// A worker that dies mid-send leaves the lease to expire; the delivery is then sent again with the
// same attempt number. Receivers deduplicate on `webhook-id` (the event ID), as Standard Webhooks
// asks: delivery is at least once.
//
// Every time is passed in by the caller, so the retry schedule can be tested with a fake clock.
import { newUuid, toPublicId, type Uuid } from "@centrava/core";
import { and, eq, inArray, sql } from "drizzle-orm";
import { type EventRecord, eventEnvelope } from "./events.js";
import { announceException, type ExceptionToOpen, openException } from "./exceptions.js";
import { outboxEvents, webhookAttempts, webhookDeliveries, webhookEndpoints } from "./schema/index.js";
import type { Environment, SystemDatabase, Tx } from "./tenant.js";

/** How long a claimed delivery stays leased: well above the 10 s request deadline. */
export const DELIVERY_LEASE_MS = 60_000;
/** Concurrent deliveries per endpoint (webhooks.md §5). */
export const MAX_IN_FLIGHT_PER_ENDPOINT = 10;

export interface ClaimedEndpoint {
  readonly id: string;
  readonly url: string;
  readonly secretCiphertext: Uint8Array;
  /** Set only while the previous secret's overlap lasts (at claim time). */
  readonly previousSecretCiphertext: Uint8Array | null;
}

export interface ClaimedDelivery {
  readonly id: string;
  readonly orgId: string;
  readonly environment: Environment;
  /** Attempts already recorded; this one will be number `attemptCount + 1`. */
  readonly attemptCount: number;
  /**
   * Retried by hand (P6-T06): `pending` after an attempt, which only a manual retry produces. It
   * gets this one attempt; a retryable failure ends it `failed`, not on the automatic schedule.
   */
  readonly manual: boolean;
  readonly event: EventRecord;
  readonly endpoint: ClaimedEndpoint;
}

/** Leases up to `limit` due deliveries of enabled endpoints. */
export async function claimDueDeliveries(
  database: SystemDatabase,
  options: { now: Date; limit: number; leaseMs?: number; maxInFlightPerEndpoint?: number },
): Promise<ClaimedDelivery[]> {
  const { now, limit } = options;
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError("limit must be a positive integer");
  const lockedUntil = new Date(now.getTime() + (options.leaseMs ?? DELIVERY_LEASE_MS));
  const maxInFlight = options.maxInFlightPerEndpoint ?? MAX_IN_FLIGHT_PER_ENDPOINT;

  return database.systemTx(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('centrava.webhook_dispatch.claim', 0))`);

    // An endpoint deleted (archived) before its deliveries went out: they will never be sent. They
    // end as `failed` with no attempt, visible in the delivery log, and are not retried.
    await tx.execute(sql`
      UPDATE webhook_deliveries d
      SET status = 'failed', next_attempt_at = NULL, locked_until = NULL
      FROM webhook_endpoints w
      WHERE w.id = d.endpoint_id AND w.status = 'archived'
        AND d.status IN ('pending', 'failed_retrying')
    `);

    const claimed = await tx.execute<{ id: string; endpoint_id: string; event_id: string }>(sql`
      WITH in_flight AS (
        SELECT endpoint_id, count(*)::int AS busy
        FROM webhook_deliveries
        WHERE locked_until IS NOT NULL AND locked_until > ${now.toISOString()}::timestamptz
        GROUP BY endpoint_id
      ),
      due AS (
        SELECT d.id, d.endpoint_id, d.next_attempt_at,
          row_number() OVER (PARTITION BY d.endpoint_id ORDER BY d.next_attempt_at, d.id) AS position
        FROM webhook_deliveries d
        JOIN webhook_endpoints w
          ON w.id = d.endpoint_id AND w.org_id = d.org_id AND w.environment = d.environment
        WHERE d.status IN ('pending', 'failed_retrying')
          AND d.next_attempt_at <= ${now.toISOString()}::timestamptz
          AND (d.locked_until IS NULL OR d.locked_until <= ${now.toISOString()}::timestamptz)
          AND w.status = 'enabled'
      ),
      chosen AS (
        SELECT due.id
        FROM due LEFT JOIN in_flight f ON f.endpoint_id = due.endpoint_id
        WHERE due.position + coalesce(f.busy, 0) <= ${maxInFlight}
        ORDER BY due.next_attempt_at, due.id
        LIMIT ${limit}
      )
      UPDATE webhook_deliveries d
      SET locked_until = ${lockedUntil.toISOString()}::timestamptz
      FROM chosen
      WHERE d.id = chosen.id
      RETURNING d.id, d.endpoint_id, d.event_id
    `);
    if (claimed.rows.length === 0) return [];

    const deliveries = await tx
      .select({
        id: webhookDeliveries.id,
        orgId: webhookDeliveries.orgId,
        environment: webhookDeliveries.environment,
        attemptCount: webhookDeliveries.attemptCount,
        status: webhookDeliveries.status,
        eventId: webhookDeliveries.eventId,
        endpointId: webhookDeliveries.endpointId,
      })
      .from(webhookDeliveries)
      .where(
        inArray(
          webhookDeliveries.id,
          claimed.rows.map((row) => row.id),
        ),
      );
    const events = await tx
      .select({
        id: outboxEvents.id,
        environment: outboxEvents.environment,
        type: outboxEvents.type,
        apiVersion: outboxEvents.apiVersion,
        payload: outboxEvents.payload,
        createdAt: outboxEvents.createdAt,
      })
      .from(outboxEvents)
      .where(inArray(outboxEvents.id, [...new Set(deliveries.map((delivery) => delivery.eventId))]));
    const endpoints = await tx
      .select({
        id: webhookEndpoints.id,
        url: webhookEndpoints.url,
        secretCiphertext: webhookEndpoints.secretCiphertext,
        previousSecretCiphertext: webhookEndpoints.previousSecretCiphertext,
        previousSecretExpiresAt: webhookEndpoints.previousSecretExpiresAt,
      })
      .from(webhookEndpoints)
      .where(inArray(webhookEndpoints.id, [...new Set(deliveries.map((delivery) => delivery.endpointId))]));

    const eventById = new Map(events.map((event) => [event.id, event]));
    const endpointById = new Map(endpoints.map((endpoint) => [endpoint.id, endpoint]));
    return deliveries
      .map((delivery): ClaimedDelivery => {
        const event = eventById.get(delivery.eventId);
        const endpoint = endpointById.get(delivery.endpointId);
        if (event === undefined || endpoint === undefined)
          throw new Error("claimed delivery lost its event or endpoint");
        const overlap = endpoint.previousSecretExpiresAt !== null && endpoint.previousSecretExpiresAt > now;
        return {
          id: delivery.id,
          orgId: delivery.orgId,
          environment: delivery.environment,
          attemptCount: delivery.attemptCount,
          manual: delivery.status === "pending" && delivery.attemptCount > 0,
          event,
          endpoint: {
            id: endpoint.id,
            url: endpoint.url,
            secretCiphertext: endpoint.secretCiphertext,
            previousSecretCiphertext: overlap ? endpoint.previousSecretCiphertext : null,
          },
        };
      })
      .sort((a, b) => a.id.localeCompare(b.id));
  });
}

export type DeliveryStatusAfterAttempt = "succeeded" | "failed_retrying" | "failed" | "dead";

export interface DeliveryAttemptRecord {
  readonly attemptedAt: Date;
  readonly durationMs: number;
  /** The HTTP status, when a response arrived. */
  readonly responseStatus: number | null;
  /** At most 2 KB of the response body (bytes), no NUL characters. */
  readonly responseBodyExcerpt: string | null;
  /** Why no usable response arrived: `timeout`, `connection`, `tls`, `dns`, `ssrf_blocked`, … */
  readonly errorCode: string | null;
  readonly status: DeliveryStatusAfterAttempt;
  /** When to try again; set exactly when the status is `failed_retrying`. */
  readonly nextAttemptAt: Date | null;
  /** The endpoint answered 410 Gone: disable it and tell the organization. */
  readonly endpointGone: boolean;
}

/** False when another worker already recorded this attempt (an expired lease): nothing changed. */
export async function recordDeliveryAttempt(
  database: SystemDatabase,
  delivery: ClaimedDelivery,
  attempt: DeliveryAttemptRecord,
): Promise<boolean> {
  if ((attempt.status === "failed_retrying") !== (attempt.nextAttemptAt !== null)) {
    throw new RangeError("nextAttemptAt must be set exactly for failed_retrying");
  }
  const attemptNumber = delivery.attemptCount + 1;
  return database.systemTx(async (tx) => {
    const updated = await tx
      .update(webhookDeliveries)
      .set({
        status: attempt.status,
        attemptCount: attemptNumber,
        nextAttemptAt: attempt.nextAttemptAt,
        lastAttemptAt: attempt.attemptedAt,
        lockedUntil: null,
      })
      .where(
        and(
          eq(webhookDeliveries.id, delivery.id),
          eq(webhookDeliveries.attemptCount, delivery.attemptCount),
          inArray(webhookDeliveries.status, ["pending", "failed_retrying"]),
        ),
      )
      .returning({ id: webhookDeliveries.id });
    if (updated.length === 0) return false;

    await tx.insert(webhookAttempts).values({
      id: newUuid(),
      orgId: delivery.orgId,
      environment: delivery.environment,
      deliveryId: delivery.id,
      attemptNumber,
      attemptedAt: attempt.attemptedAt,
      durationMs: attempt.durationMs,
      responseStatus: attempt.responseStatus,
      responseBodyExcerpt: attempt.responseBodyExcerpt,
      errorCode: attempt.errorCode,
    });

    const evidence = {
      endpoint: toPublicId("we", delivery.endpoint.id as Uuid),
      // The host only: some receivers put tokens in the path or query string.
      host: hostOf(delivery.endpoint.url),
      delivery: toPublicId("wd", delivery.id as Uuid),
      event: eventEnvelope(delivery.event).id,
      event_type: delivery.event.type,
      attempts: attemptNumber,
      last_response_status: attempt.responseStatus,
      last_error: attempt.errorCode,
    };

    if (attempt.endpointGone) {
      const disabled = await tx
        .update(webhookEndpoints)
        .set({ status: "auto_disabled", updatedAt: sql`now()` })
        .where(and(eq(webhookEndpoints.id, delivery.endpoint.id), eq(webhookEndpoints.status, "enabled")))
        .returning({ id: webhookEndpoints.id });
      if (disabled.length > 0) {
        await openAndAnnounce(tx, {
          orgId: delivery.orgId,
          environment: delivery.environment,
          type: "webhook_endpoint_disabled",
          severity: "warning",
          title: `Webhook endpoint at ${evidence.host} answered 410 Gone and was disabled; enable it again once it is fixed`,
          details: evidence,
          dedupeKey: `webhook_endpoint_disabled:${delivery.endpoint.id}`,
          subject: { type: "webhook_endpoint", id: delivery.endpoint.id },
        });
      }
    }

    if (attempt.status === "dead") {
      // One open exception per endpoint: later dead letters update its details.
      await openAndAnnounce(tx, {
        orgId: delivery.orgId,
        environment: delivery.environment,
        type: "webhook_dead_letter",
        severity: "warning",
        title: `A webhook to ${evidence.host} failed ${attemptNumber} times over more than a day and will not be retried automatically`,
        details: evidence,
        dedupeKey: `webhook_dead_letter:${delivery.endpoint.id}`,
        subject: { type: "webhook_endpoint", id: delivery.endpoint.id },
      });
    }
    return true;
  });
}

async function openAndAnnounce(tx: Tx, toOpen: ExceptionToOpen): Promise<void> {
  const exception = await openException(tx, toOpen);
  await announceException(tx, exception, toOpen);
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "an invalid URL";
  }
}
