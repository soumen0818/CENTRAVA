// The event log for the API (P5-T11, webhooks.md §1): the tenant's outbox events, read inside
// `tenantTx` as centrava_app under row-level security. Events are immutable (trigger, migration
// 0009); the same rows feed webhooks, so polling the log and receiving webhooks show the same objects.
// Test pings (`webhook.ping`, aimed at one endpoint) are delivery-only and never appear in the log.
import { toPublicId, type Uuid } from "@centrava/core";
import { and, desc, eq, gte, inArray, isNull, lt, type SQL } from "drizzle-orm";
import { outboxEvents } from "./schema/index.js";
import type { Environment, Tx } from "./tenant.js";

/** The schema version of event payloads written today (`api_version`). */
export const OUTBOX_API_VERSION = "2026-12-15";

export interface EventRecord {
  id: string;
  environment: Environment;
  type: string;
  apiVersion: string;
  /** `{ object: … }`: a snapshot of the object at event time. */
  payload: Record<string, unknown>;
  createdAt: Date;
}

const EVENT = {
  id: outboxEvents.id,
  environment: outboxEvents.environment,
  type: outboxEvents.type,
  apiVersion: outboxEvents.apiVersion,
  payload: outboxEvents.payload,
  createdAt: outboxEvents.createdAt,
};

/** A page of the tenant's events, newest first (keyset on the UUIDv7 ID). */
export async function listEvents(
  tx: Tx,
  filters: {
    limit: number;
    startingAfter?: string | undefined;
    types?: readonly string[] | undefined;
    createdGte?: Date | undefined;
    createdLt?: Date | undefined;
  },
): Promise<{ events: EventRecord[]; hasMore: boolean }> {
  const conditions: (SQL | undefined)[] = [
    isNull(outboxEvents.endpointId),
    filters.startingAfter === undefined ? undefined : lt(outboxEvents.id, filters.startingAfter),
    filters.types === undefined || filters.types.length === 0
      ? undefined
      : inArray(outboxEvents.type, [...filters.types]),
    filters.createdGte === undefined ? undefined : gte(outboxEvents.createdAt, filters.createdGte),
    filters.createdLt === undefined ? undefined : lt(outboxEvents.createdAt, filters.createdLt),
  ];
  const rows = await tx
    .select(EVENT)
    .from(outboxEvents)
    .where(and(...conditions))
    .orderBy(desc(outboxEvents.id))
    .limit(filters.limit + 1);
  return { events: rows.slice(0, filters.limit), hasMore: rows.length > filters.limit };
}

export async function findEvent(tx: Tx, id: string): Promise<EventRecord | undefined> {
  const [row] = await tx
    .select(EVENT)
    .from(outboxEvents)
    .where(and(eq(outboxEvents.id, id), isNull(outboxEvents.endpointId)))
    .limit(1);
  return row;
}

/** Records an event in the caller's transaction, exactly once per `eventKey` (unique). */
export async function insertEvent(
  tx: Tx,
  event: {
    id: string;
    orgId: string;
    environment: Environment;
    type: string;
    eventKey: string;
    apiVersion: string;
    object: Record<string, unknown>;
  },
): Promise<void> {
  const { object, ...columns } = event;
  await tx.insert(outboxEvents).values({ ...columns, payload: { object } });
}

/**
 * An event as the API's event log shows it and as its webhook body is sent (webhooks.md §3): the
 * same envelope in both places, so a receiver can compare a webhook with `GET /v1/events/{id}`.
 */
export function eventEnvelope(event: EventRecord) {
  return {
    id: toPublicId("evt", event.id as Uuid),
    object: "event" as const,
    type: event.type,
    api_version: event.apiVersion,
    created_at: event.createdAt.toISOString(),
    environment: event.environment,
    data: { object: (event.payload["object"] ?? {}) as Record<string, unknown> },
  };
}
