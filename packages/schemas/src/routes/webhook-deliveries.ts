// Webhook deliveries (P6-T06, webhooks.md §5): the delivery log, one delivery per event and endpoint
// with its attempts, and manual retries. A retry adds an attempt to the same delivery: the event,
// and so the `webhook-id` the receiver deduplicates on, never changes.
import { z } from "zod";
import { listOf, paginationQuery, publicId, repeatableQuery, timeRangeQuery, timestamp } from "../contract/common.js";
import { defineRoute } from "../contract/route.js";
import { EVENT_TYPES } from "./events.js";

/** Deliveries one bulk retry call queues at most; call again while `has_more` is true. */
export const MAX_BULK_RETRY = 1000;

export const WEBHOOK_DELIVERY_STATUSES = ["pending", "succeeded", "failed_retrying", "failed", "dead"] as const;

const status = z.enum(WEBHOOK_DELIVERY_STATUSES).meta({
  description:
    "`pending`: queued (new, or retried by hand). `succeeded`: answered with 2xx. `failed_retrying`: failed, retried automatically at `next_attempt_at`. `failed`: refused by the receiver (a 4xx other than 408 and 429, or a redirect), or a manual retry failed; not retried automatically. `dead`: failed 8 times over about 27 hours; not retried automatically. Every status except `pending` can be retried by hand.",
});

export const WebhookAttemptSchema = z
  .object({
    attempt_number: z.number().int().min(1),
    attempted_at: timestamp,
    duration_ms: z.number().int().min(0),
    response_status: z.number().int().nullable().meta({ description: "The HTTP status, when a response arrived." }),
    response_body_excerpt: z.string().nullable().meta({
      description: "Up to 2 KB of the response body, kept for 90 days.",
    }),
    error_code: z
      .string()
      .nullable()
      .meta({
        description:
          "Why no response arrived: `timeout`, `connection`, `tls`, `dns`, `ssrf_blocked` (the URL now points at a non-public address), `secret_unavailable` (a Centrava configuration problem; nothing was sent).",
        examples: ["timeout"],
      }),
  })
  .meta({ id: "WebhookAttempt", description: "One HTTP request of a delivery." });

const webhookDeliveryFields = {
  id: publicId("wd"),
  object: z.literal("webhook_delivery"),
  environment: z.enum(["testnet", "mainnet"]),
  endpoint: publicId("we"),
  event: publicId("evt").meta({ description: "The event delivered; also the `webhook-id` header of every attempt." }),
  event_type: z.enum([...EVENT_TYPES, "webhook.ping"]),
  status,
  attempt_count: z.number().int().min(0),
  next_attempt_at: timestamp
    .nullable()
    .meta({ description: "When it will be sent (next); set for `pending` and `failed_retrying` only." }),
  last_attempt_at: timestamp.nullable(),
  created_at: timestamp,
};

export const WebhookDeliverySchema = z.object(webhookDeliveryFields).meta({
  id: "WebhookDelivery",
  description: "One event sent to one endpoint, retried until it succeeds or gives up.",
});

export const WebhookDeliveryWithAttemptsSchema = z
  .object({
    ...webhookDeliveryFields,
    attempts: z.array(WebhookAttemptSchema).meta({ description: "Oldest first." }),
  })
  .meta({ id: "WebhookDeliveryWithAttempts", description: "A delivery with its attempts." });

export const WebhookDeliveryListSchema = listOf(WebhookDeliverySchema, "WebhookDeliveryList");

export const WebhookDeliveryRetrySchema = z
  .object({
    object: z.literal("webhook_delivery_retry"),
    retried: z.number().int().min(0).meta({ description: "Deliveries queued by this call." }),
    has_more: z.boolean().meta({
      description: `True when more deliveries matched than one call queues (${MAX_BULK_RETRY}): call again to queue the rest.`,
    }),
  })
  .meta({ id: "WebhookDeliveryRetry", description: "The result of a bulk retry." });

export const listWebhookDeliveries = defineRoute({
  operationId: "listWebhookDeliveries",
  method: "get",
  path: "/v1/webhook-deliveries",
  tag: "Webhook deliveries",
  summary: "List webhook deliveries",
  description:
    "The delivery log, newest first, without attempts (get a delivery for those). Filter by endpoint, event, deposit, outflow, status (repeatable) and creation time. Test pings are included.",
  access: { permission: "webhooks:read" },
  request: {
    query: z.strictObject({
      ...paginationQuery("wd"),
      endpoint: publicId("we").optional().meta({ description: "Only deliveries to this endpoint." }),
      event: publicId("evt").optional().meta({ description: "Only deliveries of this event." }),
      deposit: publicId("dep").optional().meta({ description: "Only deliveries of this deposit's events." }),
      outflow: publicId("out").optional().meta({ description: "Only deliveries of this outflow's events." }),
      status: repeatableQuery(WEBHOOK_DELIVERY_STATUSES).meta({ description: "Only deliveries in these statuses." }),
      ...timeRangeQuery("created", "deliveries"),
    }),
  },
  response: { status: 200, description: "A page of deliveries.", schema: WebhookDeliveryListSchema },
});

export const getWebhookDelivery = defineRoute({
  operationId: "getWebhookDelivery",
  method: "get",
  path: "/v1/webhook-deliveries/{id}",
  tag: "Webhook deliveries",
  summary: "Get a webhook delivery",
  description: "The delivery with every attempt: status code or error, duration and the start of the response body.",
  access: { permission: "webhooks:read" },
  request: { params: z.strictObject({ id: publicId("wd") }) },
  response: { status: 200, description: "The delivery.", schema: WebhookDeliveryWithAttemptsSchema },
  errors: ["resource_not_found"],
});

export const retryWebhookDelivery = defineRoute({
  operationId: "retryWebhookDelivery",
  method: "post",
  path: "/v1/webhook-deliveries/{id}/retry",
  tag: "Webhook deliveries",
  summary: "Retry a webhook delivery",
  description:
    "Sends the delivery again within seconds, with the same event and `webhook-id`. A `failed`, `dead` or `succeeded` delivery gets one more attempt: if it fails it ends `failed`, without automatic retries. A `failed_retrying` delivery is sent now instead of at `next_attempt_at`, and keeps its automatic retries. A `pending` delivery is already queued and is returned unchanged. The endpoint must be enabled.",
  access: { permission: "webhooks:write" },
  request: { params: z.strictObject({ id: publicId("wd") }) },
  response: { status: 200, description: "The delivery, queued.", schema: WebhookDeliverySchema },
  errors: ["resource_not_found", "webhook_endpoint_archived", "webhook_endpoint_disabled"],
});

export const retryWebhookEndpointDeliveries = defineRoute({
  operationId: "retryWebhookEndpointDeliveries",
  method: "post",
  path: "/v1/webhook-endpoints/{id}/retry-deliveries",
  tag: "Webhook deliveries",
  summary: "Retry an endpoint's failed deliveries",
  description: `After fixing a receiver: queues one more attempt for each of the endpoint's \`failed\` and \`dead\` deliveries created in a time range, oldest first, at most ${MAX_BULK_RETRY} per call. Each behaves like a single retry. The endpoint must be enabled.`,
  access: { permission: "webhooks:write" },
  request: {
    params: z.strictObject({ id: publicId("we") }),
    body: z.strictObject({
      created: z
        .strictObject({
          gte: z.iso
            .datetime({ offset: true })
            .meta({ description: "Deliveries created at or after this time (RFC 3339)." }),
          lt: z.iso
            .datetime({ offset: true })
            .optional()
            .meta({ description: "Deliveries created before this time (RFC 3339). Default: now." }),
        })
        .refine((range) => range.lt === undefined || new Date(range.gte) < new Date(range.lt), {
          message: "created.gte must be before created.lt",
        }),
      status: z
        .array(z.enum(["failed", "dead"]))
        .min(1)
        .max(2)
        .optional()
        .meta({ description: "Which deliveries to retry. Default both." }),
    }),
  },
  response: { status: 200, description: "How many deliveries were queued.", schema: WebhookDeliveryRetrySchema },
  errors: ["resource_not_found", "webhook_endpoint_archived", "webhook_endpoint_disabled"],
});
