import type { CentravaEvent } from "../events.js";
import { getEvent, listEvents } from "../generated/sdk.gen.js";
import type { ListEventsData } from "../generated/types.gen.js";
import { type PagePromise, paginate } from "../pagination.js";
import { encodeQuery, type ListParams, pathId } from "../query.js";
import type { RequestOptions, Transport, WithResponse } from "../transport.js";

export type EventListParams = ListParams<NonNullable<ListEventsData["query"]>>;

/**
 * The event log: everything webhooks were told, to catch up after an outage. The API types
 * `data.object` loosely; events.ts names the resource behind each `type`.
 */
export class Events {
  readonly #transport: Transport;

  constructor(transport: Transport) {
    this.#transport = transport;
  }

  get(id: string, options?: RequestOptions): Promise<WithResponse<CentravaEvent>> {
    return this.#transport.repeatable(
      async (call) => getEvent({ ...call, path: { id: pathId(id) } }),
      options,
    ) as Promise<WithResponse<CentravaEvent>>;
  }

  /** Newest first. */
  list(params: EventListParams = {}, options?: RequestOptions): PagePromise<CentravaEvent> {
    return paginate((cursor) =>
      this.#transport.repeatable(
        async (call) =>
          listEvents({ ...call, query: encodeQuery(cursor ? { ...params, starting_after: cursor } : params) }),
        options,
      ),
    ) as PagePromise<CentravaEvent>;
  }
}
