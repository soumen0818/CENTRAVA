import { getWebhookDelivery, listWebhookDeliveries, retryWebhookDelivery } from "../generated/sdk.gen.js";
import type { ListWebhookDeliveriesData, WebhookDelivery } from "../generated/types.gen.js";
import { type PagePromise, paginate } from "../pagination.js";
import { encodeQuery, type ListParams, pathId } from "../query.js";
import type { RequestOptions, Transport, WithResponse, WriteOptions } from "../transport.js";

export type WebhookDeliveryListParams = ListParams<NonNullable<ListWebhookDeliveriesData["query"]>>;

/** The delivery log: each event to each endpoint, with its attempts. */
export class WebhookDeliveries {
  readonly #transport: Transport;

  constructor(transport: Transport) {
    this.#transport = transport;
  }

  get(id: string, options?: RequestOptions): Promise<WithResponse<WebhookDelivery>> {
    return this.#transport.repeatable(
      async (call) => getWebhookDelivery({ ...call, path: { id: pathId(id) } }),
      options,
    );
  }

  /** Newest first. */
  list(params: WebhookDeliveryListParams = {}, options?: RequestOptions): PagePromise<WebhookDelivery> {
    return paginate((cursor) =>
      this.#transport.repeatable(
        async (call) =>
          listWebhookDeliveries({
            ...call,
            query: encodeQuery(cursor ? { ...params, starting_after: cursor } : params),
          }),
        options,
      ),
    );
  }

  /** Sends it once more, now: the same event with the same ID. */
  retry(id: string, options?: WriteOptions): Promise<WithResponse<WebhookDelivery>> {
    return this.#transport.keyed(async (call) => retryWebhookDelivery({ ...call, path: { id: pathId(id) } }), options);
  }
}
