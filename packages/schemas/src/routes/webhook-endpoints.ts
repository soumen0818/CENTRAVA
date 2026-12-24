// Webhook endpoints (P6-T01, webhooks.md, PRD FR-DEV-3..6): where Centrava sends events, which
// events, and the secret that signs them (Standard Webhooks). The secret is returned only when it
// is made (creation and rotation) and is never readable again: the database keeps it encrypted, and
// the API's database role cannot even read the ciphertext.
import { z } from "zod";
import { listOf, paginationQuery, publicId, timestamp } from "../contract/common.js";
import { defineRoute } from "../contract/route.js";
import { EVENT_TYPES } from "./events.js";

/** Live (non-archived) endpoints an organization may have per environment. */
export const MAX_WEBHOOK_ENDPOINTS = 16;
/** Longest overlap after a rotation, while both the old and the new secret sign deliveries. */
export const MAX_SECRET_OVERLAP_HOURS = 24;

export const WEBHOOK_ENDPOINT_STATUSES = ["enabled", "disabled", "auto_disabled", "archived"] as const;

const status = z.enum(WEBHOOK_ENDPOINT_STATUSES).meta({
  description:
    "`enabled`: receives events. `disabled`: paused by you, receives nothing. `auto_disabled`: paused by Centrava after the endpoint answered `410 Gone` or failed every delivery for 5 days; enable it again once it is fixed. `archived`: deleted, final; its delivery log is kept.",
});

const url = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .meta({
    description:
      "Where events are sent: `https://` on port 443 or 8443, a public host name or address, no user name or password. Checked when saved and again before every delivery.",
    examples: ["https://merchant.example/webhooks/centrava"],
  });

const description = z
  .string()
  .trim()
  .max(500)
  .nullable()
  .meta({ description: "A note to tell endpoints apart.", examples: ["Production order service"] });

const eventTypes = z
  .array(z.enum(EVENT_TYPES))
  .refine((list) => new Set(list).size === list.length, { message: "event types must not repeat" })
  .meta({ description: "The events this endpoint receives. Empty: every event, including types added later." });

const webhookEndpointFields = {
  id: publicId("we"),
  object: z.literal("webhook_endpoint"),
  environment: z.enum(["testnet", "mainnet"]),
  url: z.string().meta({ examples: ["https://merchant.example/webhooks/centrava"] }),
  description: z
    .string()
    .nullable()
    .meta({ examples: ["Production order service"] }),
  event_types: z.array(z.enum(EVENT_TYPES)).meta({ description: "Empty: every event type." }),
  status,
  previous_secret_expires_at: timestamp.nullable().meta({
    description:
      "After a rotation, until when the previous secret still signs deliveries (each delivery then carries two signatures). Null when only one secret is in use.",
  }),
  created_at: timestamp,
  updated_at: timestamp,
};

export const WebhookEndpointSchema = z
  .object(webhookEndpointFields)
  .meta({ id: "WebhookEndpoint", description: "Where events are sent. Never includes the signing secret." });

const secret = z.string().meta({
  description:
    "The signing secret (Standard Webhooks). Shown only in this response and never retrievable again: store it in your secret manager now. Rotate it to get a new one.",
  examples: ["whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"],
});

export const WebhookEndpointWithSecretSchema = z.object({ ...webhookEndpointFields, secret }).meta({
  id: "WebhookEndpointWithSecret",
  description: "A webhook endpoint with its new signing secret (creation and rotation only).",
});

export const WebhookEndpointListSchema = listOf(WebhookEndpointSchema, "WebhookEndpointList");

export const WebhookPingSchema = z
  .object({
    id: publicId("evt"),
    object: z.literal("event"),
    type: z.literal("webhook.ping"),
    api_version: z.string().meta({ examples: ["2026-12-15"] }),
    created_at: timestamp,
    environment: z.enum(["testnet", "mainnet"]),
    data: z.object({ object: WebhookEndpointSchema }),
  })
  .meta({
    id: "WebhookPing",
    description:
      "A test event, sent to one endpoint only and signed like every other event. It is not in the event log (`GET /v1/events`).",
  });

const endpointParams = z.strictObject({ id: publicId("we") });

export const createWebhookEndpoint = defineRoute({
  operationId: "createWebhookEndpoint",
  method: "post",
  path: "/v1/webhook-endpoints",
  tag: "Webhook endpoints",
  summary: "Create a webhook endpoint",
  description: `Adds an endpoint in this environment. The response holds the signing secret, once: Centrava stores it encrypted and never shows it again. The URL is checked now (scheme, port, and every address its host name resolves to must be public) and again before every delivery. At most ${MAX_WEBHOOK_ENDPOINTS} endpoints that are not archived per environment.`,
  access: { permission: "webhooks:write" },
  request: {
    body: z.strictObject({
      url,
      description: description.optional(),
      event_types: eventTypes.optional(),
    }),
  },
  response: { status: 201, description: "The new endpoint, with its secret.", schema: WebhookEndpointWithSecretSchema },
  errors: ["webhook_url_not_allowed", "webhook_endpoint_limit_reached"],
  // A stored response would keep the secret for 24 hours; the secret must exist only in this reply.
  idempotency: { unsupported: "the response contains the endpoint's signing secret, which is never stored readable" },
});

export const listWebhookEndpoints = defineRoute({
  operationId: "listWebhookEndpoints",
  method: "get",
  path: "/v1/webhook-endpoints",
  tag: "Webhook endpoints",
  summary: "List webhook endpoints",
  description: "Every endpoint of the organization in this environment, archived ones included. Never the secret.",
  access: { permission: "webhooks:read" },
  request: { query: z.strictObject(paginationQuery("we")) },
  response: { status: 200, description: "A page of endpoints.", schema: WebhookEndpointListSchema },
});

export const getWebhookEndpoint = defineRoute({
  operationId: "getWebhookEndpoint",
  method: "get",
  path: "/v1/webhook-endpoints/{id}",
  tag: "Webhook endpoints",
  summary: "Get a webhook endpoint",
  access: { permission: "webhooks:read" },
  request: { params: endpointParams },
  response: { status: 200, description: "The endpoint.", schema: WebhookEndpointSchema },
  errors: ["resource_not_found"],
});

export const updateWebhookEndpoint = defineRoute({
  operationId: "updateWebhookEndpoint",
  method: "patch",
  path: "/v1/webhook-endpoints/{id}",
  tag: "Webhook endpoints",
  summary: "Update a webhook endpoint",
  description:
    "Changes the URL (checked like at creation), the description, the event types, or pauses (`disabled`) and resumes (`enabled`) the endpoint. Enabling an `auto_disabled` endpoint resumes it too. The secret is changed only by rotation. Archived endpoints cannot be changed.",
  access: { permission: "webhooks:write" },
  request: {
    params: endpointParams,
    body: z
      .strictObject({
        url: url.optional(),
        description: description.optional(),
        event_types: eventTypes.optional(),
        status: z.enum(["enabled", "disabled"]).optional().meta({ description: "To archive an endpoint, delete it." }),
      })
      .refine((body) => Object.values(body).some((value) => value !== undefined), {
        message: "send at least one of url, description, event_types, status",
      }),
  },
  response: { status: 200, description: "The endpoint after the change.", schema: WebhookEndpointSchema },
  errors: ["resource_not_found", "webhook_endpoint_archived", "webhook_url_not_allowed"],
});

export const deleteWebhookEndpoint = defineRoute({
  operationId: "deleteWebhookEndpoint",
  method: "delete",
  path: "/v1/webhook-endpoints/{id}",
  tag: "Webhook endpoints",
  summary: "Delete a webhook endpoint",
  description:
    "Archives the endpoint: it receives nothing more, and its deliveries stay in the delivery log. Final; create a new endpoint to receive events again. Deleting an archived endpoint changes nothing and returns it.",
  access: { permission: "webhooks:write" },
  request: { params: endpointParams },
  response: { status: 200, description: "The archived endpoint.", schema: WebhookEndpointSchema },
  errors: ["resource_not_found"],
});

export const rotateWebhookEndpointSecret = defineRoute({
  operationId: "rotateWebhookEndpointSecret",
  method: "post",
  path: "/v1/webhook-endpoints/{id}/rotate-secret",
  tag: "Webhook endpoints",
  summary: "Rotate the signing secret",
  description: `Makes a new signing secret, returned once. The previous secret keeps signing for \`overlap_hours\` (default and maximum ${MAX_SECRET_OVERLAP_HOURS}): during the overlap every delivery carries two signatures, so you can deploy the new secret without missing a webhook. \`0\` stops the previous secret at once (for a leaked secret). Rotating again during an overlap retires the oldest secret immediately: never more than two are valid.`,
  access: { permission: "webhooks:write" },
  request: {
    params: endpointParams,
    body: z
      .strictObject({
        overlap_hours: z
          .number()
          .int()
          .min(0)
          .max(MAX_SECRET_OVERLAP_HOURS)
          .optional()
          .meta({ description: `How long the previous secret stays valid. Default ${MAX_SECRET_OVERLAP_HOURS}.` }),
      })
      .optional(),
  },
  response: {
    status: 200,
    description: "The endpoint, with its new secret.",
    schema: WebhookEndpointWithSecretSchema,
  },
  errors: ["resource_not_found", "webhook_endpoint_archived"],
  idempotency: { unsupported: "the response contains the endpoint's signing secret, which is never stored readable" },
});

export const testWebhookEndpoint = defineRoute({
  operationId: "testWebhookEndpoint",
  method: "post",
  path: "/v1/webhook-endpoints/{id}/test",
  tag: "Webhook endpoints",
  summary: "Send a test event",
  description:
    "Queues a `webhook.ping` event for this endpoint only, whatever event types it receives. It is delivered and signed like any other event and appears in the endpoint's delivery log, but not in the event log. Not for disabled or archived endpoints.",
  access: { permission: "webhooks:write" },
  request: { params: endpointParams },
  response: { status: 202, description: "The queued test event.", schema: WebhookPingSchema },
  errors: ["resource_not_found", "webhook_endpoint_archived", "webhook_endpoint_disabled"],
});
