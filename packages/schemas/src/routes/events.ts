// The event log (P5-T11, webhooks.md §1): every event the organization's webhooks are sent, kept
// for polling. An integration can catch up after downtime, or work without webhooks at all.
import { z } from "zod";
import { listOf, paginationQuery, publicId, repeatableQuery, timeRangeQuery, timestamp } from "../contract/common.js";
import { defineRoute } from "../contract/route.js";

/** Event types the platform emits today (webhooks.md §2). Add a type here before emitting it. */
export const EVENT_TYPES = [
  "deposit.credited",
  "deposit.unmatched",
  "outflow.detected",
  "reconciliation.completed",
  "exception.opened",
  "exception.resolved",
] as const;

export const EventSchema = z
  .object({
    id: publicId("evt"),
    object: z.literal("event"),
    type: z.enum(EVENT_TYPES),
    api_version: z.string().meta({ description: "The schema version of `data.object`.", examples: ["2026-12-15"] }),
    created_at: timestamp,
    environment: z.enum(["testnet", "mainnet"]),
    data: z.object({
      object: z.record(z.string(), z.unknown()).meta({
        description:
          "A snapshot of the object at event time, in the API schema of `api_version` (Deposit, Outflow, Exception, …). Fetch the object again before acting on it.",
      }),
    }),
  })
  .meta({
    id: "Event",
    description:
      "Something that happened. The same envelope is the body of the webhook for this event (`webhook-id` = `id`).",
  });

export const EventListSchema = listOf(EventSchema, "EventList");

export const listEvents = defineRoute({
  operationId: "listEvents",
  method: "get",
  path: "/v1/events",
  tag: "Events",
  summary: "List events",
  description:
    "Newest first, with stable pages. Repeat `type` for several. Events are never changed or deleted; poll with `created[gte]` to catch up.",
  access: { permission: "events:read" },
  request: {
    query: z.strictObject({
      ...paginationQuery("evt"),
      type: repeatableQuery(EVENT_TYPES).meta({ description: "Only events of these types." }),
      ...timeRangeQuery("created", "events"),
    }),
  },
  response: { status: 200, description: "A page of events.", schema: EventListSchema },
});

export const getEvent = defineRoute({
  operationId: "getEvent",
  method: "get",
  path: "/v1/events/{id}",
  tag: "Events",
  summary: "Get an event",
  access: { permission: "events:read" },
  request: { params: z.strictObject({ id: publicId("evt") }) },
  response: { status: 200, description: "The event.", schema: EventSchema },
  errors: ["resource_not_found"],
});
