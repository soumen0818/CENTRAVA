// The developer platform: API keys, webhooks, the event outbox and idempotency keys
// (data-model.md §4.9, webhooks.md, security-architecture.md §1.2, api-guidelines.md §8).
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { bytea, createdAt, jsonObject, primaryId, tenantColumns, timestamptz } from "./columns.js";
import { idempotencyStatus, webhookDeliveryStatus, webhookEndpointStatus } from "./enums.js";
import { organizations } from "./organizations.js";

/** Server-to-server credentials. Only a keyed hash of the secret is stored, never the key. */
export const apiKeys = pgTable(
  "api_keys",
  {
    id: primaryId(),
    ...tenantColumns(),
    name: text("name").notNull(),
    /** `ck_test_` or `ck_live_` plus the 8-character public ID; used to find the key. */
    prefix: text("prefix").notNull(),
    /** HMAC-SHA256(pepper, full key). */
    secretHash: bytea("secret_hash").notNull(),
    /** Which pepper made the hash, so peppers can be rotated without breaking keys. */
    pepperVersion: smallint("pepper_version").notNull(),
    last4: text("last4").notNull(),
    permissions: text("permissions").array().notNull(),
    createdBy: uuid("created_by").notNull(),
    createdAt: createdAt(),
    lastUsedAt: timestamptz("last_used_at"),
    expiresAt: timestamptz("expires_at"),
    revokedAt: timestamptz("revoked_at"),
    revokedBy: uuid("revoked_by"),
  },
  (t) => [
    foreignKey({ name: "api_keys_org_fk", columns: [t.orgId], foreignColumns: [organizations.id] }),
    unique("api_keys_prefix_unique").on(t.prefix),
    // Tenant list index, and target of tenant-safe foreign keys (org and environment must match).
    unique("api_keys_tenant_id_unique").on(t.orgId, t.environment, t.id),
    check("api_keys_name_check", sql`char_length(${t.name}) BETWEEN 1 AND 100 AND ${t.name} ~ '[^[:space:]]'`),
    // A test key can never be a mainnet key, and the reverse.
    check(
      "api_keys_prefix_check",
      sql`${t.prefix} ~ '^ck_(test|live)_[0-9A-Za-z]{8}$'
        AND (${t.prefix} LIKE 'ck\\_live\\_%') = (${t.environment} = 'mainnet')`,
    ),
    check("api_keys_secret_hash_check", sql`octet_length(${t.secretHash}) = 32`),
    check("api_keys_pepper_version_check", sql`${t.pepperVersion} >= 1`),
    check("api_keys_last4_check", sql`char_length(${t.last4}) = 4`),
    check("api_keys_permissions_check", sql`cardinality(${t.permissions}) >= 1`),
    check("api_keys_expires_check", sql`${t.expiresAt} IS NULL OR ${t.expiresAt} > ${t.createdAt}`),
    check("api_keys_revoked_check", sql`(${t.revokedAt} IS NULL) = (${t.revokedBy} IS NULL)`),
  ],
);

/** Where a tenant receives webhooks. The secret is encrypted, not hashed: it is needed to sign. */
export const webhookEndpoints = pgTable(
  "webhook_endpoints",
  {
    id: primaryId(),
    ...tenantColumns(),
    url: text("url").notNull(),
    description: text("description"),
    /** Empty = all event types. */
    eventTypes: text("event_types").array().notNull().default(sql`'{}'::text[]`),
    status: webhookEndpointStatus("status").notNull().default("enabled"),
    /** AES-256-GCM, envelope-encrypted (security-architecture.md §3). */
    secretCiphertext: bytea("secret_ciphertext").notNull(),
    /** The secret before a rotation stays valid for an overlap window. */
    previousSecretCiphertext: bytea("previous_secret_ciphertext"),
    previousSecretExpiresAt: timestamptz("previous_secret_expires_at"),
    createdBy: uuid("created_by").notNull(),
    createdAt: createdAt(),
    updatedAt: timestamptz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => sql`now()`),
  },
  (t) => [
    foreignKey({ name: "webhook_endpoints_org_fk", columns: [t.orgId], foreignColumns: [organizations.id] }),
    // Tenant list index, and target of tenant-safe foreign keys (org and environment must match).
    unique("webhook_endpoints_tenant_id_unique").on(t.orgId, t.environment, t.id),
    // https only; plain http is possible on testnet for local development (webhooks.md §6). The
    // full SSRF checks run at send time; this is the last line of defence.
    check(
      "webhook_endpoints_url_check",
      sql`char_length(${t.url}) <= 2048
        AND (${t.url} ~ '^https://[^[:space:]]+$' OR (${t.environment} = 'testnet' AND ${t.url} ~ '^http://[^[:space:]]+$'))`,
    ),
    check(
      "webhook_endpoints_previous_secret_check",
      sql`(${t.previousSecretCiphertext} IS NULL) = (${t.previousSecretExpiresAt} IS NULL)`,
    ),
  ],
);

/** Events for the event log and webhooks (`evt_…`). Written in the same transaction as the change. */
export const outboxEvents = pgTable(
  "outbox_events",
  {
    id: primaryId(),
    ...tenantColumns(),
    type: text("type").notNull(),
    /** Makes the event exactly-once, e.g. `deposit.credited:<deposit id>`. */
    eventKey: text("event_key").notNull(),
    apiVersion: text("api_version").notNull(),
    /** Snapshot of the object at event time. */
    payload: jsonObject("payload"),
    /**
     * Set only for `webhook.ping` (an endpoint's test button): delivered to this one endpoint, and
     * kept out of the event log. Null for every real event, which fans out to all subscribers.
     */
    endpointId: uuid("endpoint_id"),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({ name: "outbox_events_org_fk", columns: [t.orgId], foreignColumns: [organizations.id] }),
    foreignKey({
      name: "outbox_events_endpoint_fk",
      columns: [t.orgId, t.environment, t.endpointId],
      foreignColumns: [webhookEndpoints.orgId, webhookEndpoints.environment, webhookEndpoints.id],
    }),
    check("outbox_events_endpoint_check", sql`(${t.endpointId} IS NOT NULL) = (${t.type} = 'webhook.ping')`),
    unique("outbox_events_event_key_unique").on(t.eventKey),
    // Tenant list index (the event log), and target of tenant-safe foreign keys.
    unique("outbox_events_tenant_id_unique").on(t.orgId, t.environment, t.id),
    // The rare event types, for the log's type filter; deposit.credited fills any page at once.
    index("outbox_events_rare_type_idx")
      .on(t.orgId, t.environment, t.type, t.id)
      .where(sql`${t.type} <> 'deposit.credited'`),
    check("outbox_events_type_check", sql`${t.type} ~ '^[a-z][a-z_]*\\.[a-z][a-z_]*$'`),
    check("outbox_events_event_key_check", sql`char_length(${t.eventKey}) BETWEEN 1 AND 255`),
    check("outbox_events_api_version_check", sql`${t.apiVersion} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`),
    check(
      "outbox_events_payload_check",
      sql`jsonb_typeof(${t.payload}) = 'object' AND octet_length(${t.payload}::text) <= 65536`,
    ),
  ],
);

/**
 * Events waiting to be fanned out to webhook endpoints (P6-T04). A trigger adds a row for every
 * outbox event in the event's own transaction (migration 0028), so no write path can skip it; the
 * worker turns each row into deliveries and deletes it, in one transaction. Short-lived: it holds
 * only the events of the last few seconds.
 */
export const webhookFanoutQueue = pgTable(
  "webhook_fanout_queue",
  {
    eventId: uuid("event_id").primaryKey(),
    ...tenantColumns(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: "webhook_fanout_queue_event_fk",
      columns: [t.orgId, t.environment, t.eventId],
      foreignColumns: [outboxEvents.orgId, outboxEvents.environment, outboxEvents.id],
    }),
  ],
);

/** One event to one endpoint. Retries add attempts, never new deliveries. */
export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: primaryId(),
    ...tenantColumns(),
    eventId: uuid("event_id").notNull(),
    endpointId: uuid("endpoint_id").notNull(),
    status: webhookDeliveryStatus("status").notNull().default("pending"),
    attemptCount: integer("attempt_count").notNull().default(0),
    nextAttemptAt: timestamptz("next_attempt_at"),
    lastAttemptAt: timestamptz("last_attempt_at"),
    /**
     * Set while a worker is sending it (a lease): other workers skip it until then, and it counts
     * towards the endpoint's in-flight limit. A worker that dies lets the lease run out and the
     * delivery is sent again (P6-T05).
     */
    lockedUntil: timestamptz("locked_until"),
    createdAt: createdAt(),
  },
  (t) => [
    // The event and the endpoint must belong to the same tenant as the delivery.
    foreignKey({
      name: "webhook_deliveries_event_fk",
      columns: [t.orgId, t.environment, t.eventId],
      foreignColumns: [outboxEvents.orgId, outboxEvents.environment, outboxEvents.id],
    }),
    foreignKey({
      name: "webhook_deliveries_endpoint_fk",
      columns: [t.orgId, t.environment, t.endpointId],
      foreignColumns: [webhookEndpoints.orgId, webhookEndpoints.environment, webhookEndpoints.id],
    }),
    unique("webhook_deliveries_event_endpoint_unique").on(t.eventId, t.endpointId),
    // Tenant list index, and target of tenant-safe foreign keys (org and environment must match).
    unique("webhook_deliveries_tenant_id_unique").on(t.orgId, t.environment, t.id),
    index("webhook_deliveries_endpoint_idx").on(t.endpointId, t.id),
    // Deliveries being sent now, counted per endpoint for its in-flight limit (P6-T05).
    index("webhook_deliveries_leased_idx").on(t.endpointId).where(sql`${t.lockedUntil} IS NOT NULL`),
    // Deliveries that did not succeed, for the status filter: few among all that did.
    index("webhook_deliveries_unsuccessful_idx")
      .on(t.orgId, t.environment, t.id)
      .where(sql`${t.status} <> 'succeeded'`),
    // The worker's queue.
    index("webhook_deliveries_due_idx").on(t.nextAttemptAt).where(sql`${t.status} IN ('pending', 'failed_retrying')`),
    check("webhook_deliveries_attempt_count_check", sql`${t.attemptCount} >= 0`),
    check(
      "webhook_deliveries_schedule_check",
      sql`(${t.status} IN ('pending', 'failed_retrying')) = (${t.nextAttemptAt} IS NOT NULL)`,
    ),
  ],
);

/** One HTTP try. The response excerpt is cleared after 90 days (data-model.md §6). */
export const webhookAttempts = pgTable(
  "webhook_attempts",
  {
    id: primaryId(),
    ...tenantColumns(),
    deliveryId: uuid("delivery_id").notNull(),
    attemptNumber: integer("attempt_number").notNull(),
    attemptedAt: timestamptz("attempted_at").notNull().defaultNow(),
    durationMs: integer("duration_ms").notNull(),
    responseStatus: smallint("response_status"),
    /** At most 2 KB of the response body. */
    responseBodyExcerpt: text("response_body_excerpt"),
    /** `timeout`, `dns`, `ssrf_blocked`, `tls`, … */
    errorCode: text("error_code"),
  },
  (t) => [
    foreignKey({
      name: "webhook_attempts_delivery_fk",
      columns: [t.orgId, t.environment, t.deliveryId],
      foreignColumns: [webhookDeliveries.orgId, webhookDeliveries.environment, webhookDeliveries.id],
    }),
    unique("webhook_attempts_number_unique").on(t.deliveryId, t.attemptNumber),
    index("webhook_attempts_tenant_idx").on(t.orgId, t.environment, t.id),
    check("webhook_attempts_number_check", sql`${t.attemptNumber} >= 1 AND ${t.durationMs} >= 0`),
    check(
      "webhook_attempts_result_check",
      sql`(${t.responseStatus} IS NOT NULL OR ${t.errorCode} IS NOT NULL)
        AND (${t.responseStatus} IS NULL OR ${t.responseStatus} BETWEEN 100 AND 599)`,
    ),
    check(
      "webhook_attempts_excerpt_check",
      sql`${t.responseBodyExcerpt} IS NULL OR octet_length(${t.responseBodyExcerpt}) <= 2048`,
    ),
  ],
);

/** Stored answers for `Idempotency-Key` (api-guidelines.md §8). Kept 24 hours. */
export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    ...tenantColumns(),
    key: text("key").notNull(),
    /** SHA-256 of method, path and body: the same key with another request is refused. */
    requestFingerprint: bytea("request_fingerprint").notNull(),
    method: text("method").notNull(),
    path: text("path").notNull(),
    status: idempotencyStatus("status").notNull().default("in_progress"),
    responseStatus: smallint("response_status"),
    /** The stored answer; null until the request has finished. */
    responseBody: jsonb("response_body").$type<unknown>(),
    createdAt: createdAt(),
    expiresAt: timestamptz("expires_at").notNull().default(sql`now() + interval '24 hours'`),
  },
  (t) => [
    primaryKey({ name: "idempotency_keys_pk", columns: [t.orgId, t.environment, t.key] }),
    foreignKey({ name: "idempotency_keys_org_fk", columns: [t.orgId], foreignColumns: [organizations.id] }),
    index("idempotency_keys_expires_idx").on(t.expiresAt),
    check("idempotency_keys_key_check", sql`char_length(${t.key}) BETWEEN 1 AND 255`),
    check("idempotency_keys_fingerprint_check", sql`octet_length(${t.requestFingerprint}) = 32`),
    check("idempotency_keys_method_check", sql`${t.method} IN ('POST', 'PUT', 'PATCH', 'DELETE')`),
    check("idempotency_keys_path_check", sql`${t.path} ~ '^/'`),
    check(
      "idempotency_keys_completed_check",
      sql`(${t.status} = 'completed') = (${t.responseStatus} IS NOT NULL AND ${t.responseBody} IS NOT NULL)
        AND (${t.responseStatus} IS NULL OR ${t.responseStatus} BETWEEN 100 AND 599)`,
    ),
    check("idempotency_keys_expires_check", sql`${t.expiresAt} > ${t.createdAt}`),
  ],
);
