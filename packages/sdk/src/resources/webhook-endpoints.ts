import {
  createWebhookEndpoint,
  deleteWebhookEndpoint,
  getWebhookEndpoint,
  listWebhookEndpoints,
  retryWebhookEndpointDeliveries,
  rotateWebhookEndpointSecret,
  testWebhookEndpoint,
  updateWebhookEndpoint,
} from "../generated/sdk.gen.js";
import type {
  CreateWebhookEndpointData,
  ListWebhookEndpointsData,
  RetryWebhookEndpointDeliveriesData,
  RotateWebhookEndpointSecretData,
  UpdateWebhookEndpointData,
  WebhookDeliveryRetry,
  WebhookEndpoint,
  WebhookEndpointWithSecret,
  WebhookPing,
} from "../generated/types.gen.js";
import { type PagePromise, paginate } from "../pagination.js";
import { encodeQuery, type ListParams, pathId } from "../query.js";
import type { RequestOptions, Transport, WithResponse, WriteOptions } from "../transport.js";

export type WebhookEndpointListParams = ListParams<NonNullable<ListWebhookEndpointsData["query"]>>;

/** Where Centrava sends events. */
export class WebhookEndpoints {
  readonly #transport: Transport;

  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * The only answer that holds the `secret`: store it. This call takes no idempotency key and is not
   * repeated after a lost answer. If it fails that way, look in `list()` for the endpoint before you
   * create another.
   */
  create(
    body: CreateWebhookEndpointData["body"],
    options?: RequestOptions,
  ): Promise<WithResponse<WebhookEndpointWithSecret>> {
    return this.#transport.once((call) => createWebhookEndpoint({ ...call, body }), options);
  }

  get(id: string, options?: RequestOptions): Promise<WithResponse<WebhookEndpoint>> {
    return this.#transport.repeatable(
      async (call) => getWebhookEndpoint({ ...call, path: { id: pathId(id) } }),
      options,
    );
  }

  /** Newest first. */
  list(params: WebhookEndpointListParams = {}, options?: RequestOptions): PagePromise<WebhookEndpoint> {
    return paginate((cursor) =>
      this.#transport.repeatable(
        async (call) =>
          listWebhookEndpoints({
            ...call,
            query: encodeQuery(cursor ? { ...params, starting_after: cursor } : params),
          }),
        options,
      ),
    );
  }

  /** An empty `event_types` means every type. */
  update(
    id: string,
    body: UpdateWebhookEndpointData["body"],
    options?: RequestOptions,
  ): Promise<WithResponse<WebhookEndpoint>> {
    return this.#transport.repeatable(
      async (call) => updateWebhookEndpoint({ ...call, path: { id: pathId(id) }, body }),
      options,
    );
  }

  /** Final: it receives nothing more. Its delivery log stays. */
  delete(id: string, options?: RequestOptions): Promise<WithResponse<WebhookEndpoint>> {
    return this.#transport.repeatable(
      async (call) => deleteWebhookEndpoint({ ...call, path: { id: pathId(id) } }),
      options,
    );
  }

  /** A new `secret`; the old one keeps signing too for `overlap_hours`. Not repeated after a lost answer. */
  rotateSecret(
    id: string,
    body: NonNullable<RotateWebhookEndpointSecretData["body"]> = {},
    options?: RequestOptions,
  ): Promise<WithResponse<WebhookEndpointWithSecret>> {
    return this.#transport.once(
      async (call) => rotateWebhookEndpointSecret({ ...call, path: { id: pathId(id) }, body }),
      options,
    );
  }

  /** Sends a `webhook.ping` to this endpoint. */
  sendTest(id: string, options?: WriteOptions): Promise<WithResponse<WebhookPing>> {
    return this.#transport.keyed(async (call) => testWebhookEndpoint({ ...call, path: { id: pathId(id) } }), options);
  }

  /** Sends the failed deliveries of a period again, after you fixed the endpoint. */
  retryDeliveries(
    id: string,
    body: RetryWebhookEndpointDeliveriesData["body"],
    options?: WriteOptions,
  ): Promise<WithResponse<WebhookDeliveryRetry>> {
    return this.#transport.keyed(
      async (call) => retryWebhookEndpointDeliveries({ ...call, path: { id: pathId(id) }, body }),
      options,
    );
  }
}
