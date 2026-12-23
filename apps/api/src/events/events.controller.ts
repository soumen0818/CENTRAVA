// The event log (P5-T11): the tenant's outbox events, in the envelope webhooks are sent with.
import { parsePublicId, toPublicId, type Uuid } from "@centrava/core";
import { type AppDatabase, type EventRecord, findEvent, listEvents } from "@centrava/db";
import {
  DEFAULT_PAGE_SIZE,
  getEvent,
  listEvents as listRoute,
  type RouteInput,
  type RouteOutput,
} from "@centrava/schemas";
import { Controller, Inject } from "@nestjs/common";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { APP_DATABASE } from "../database/database.module.js";
import { ApiError } from "../http/api-error.js";
import { Input, Route } from "../http/route.js";

type EventResponse = RouteOutput<typeof getEvent>;

function toEventResponse(event: EventRecord): EventResponse {
  return {
    id: toPublicId("evt", event.id as Uuid),
    object: "event",
    type: event.type as EventResponse["type"],
    api_version: event.apiVersion,
    created_at: event.createdAt.toISOString(),
    environment: event.environment,
    data: { object: (event.payload["object"] ?? {}) as Record<string, unknown> },
  };
}

@Controller()
export class EventsController {
  constructor(@Inject(APP_DATABASE) private readonly database: AppDatabase) {}

  @Route(listRoute)
  async list(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof listRoute>,
  ): Promise<RouteOutput<typeof listRoute>> {
    const { query } = input;
    const page = await this.database.tenantTx(principal, (tx) =>
      listEvents(tx, {
        limit: query.limit ?? DEFAULT_PAGE_SIZE,
        startingAfter: query.starting_after === undefined ? undefined : parsePublicId("evt", query.starting_after),
        types: query.type,
        createdGte: query["created[gte]"],
        createdLt: query["created[lt]"],
      }),
    );
    const data = page.events.map(toEventResponse);
    return {
      object: "list",
      data,
      has_more: page.hasMore,
      next_cursor: page.hasMore ? (data.at(-1)?.id ?? null) : null,
    };
  }

  @Route(getEvent)
  async get(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof getEvent>,
  ): Promise<EventResponse> {
    const event = await this.database.tenantTx(principal, (tx) => findEvent(tx, parsePublicId("evt", input.params.id)));
    if (event === undefined) throw new ApiError("resource_not_found", "No event with this ID.");
    return toEventResponse(event);
  }
}
