import {
  allowDestinationAsset,
  createDestination,
  disallowDestinationAsset,
  getDestination,
  listDestinations,
  updateDestination,
} from "../generated/sdk.gen.js";
import type {
  CreateDestinationData,
  Destination,
  ListDestinationsData,
  UpdateDestinationData,
} from "../generated/types.gen.js";
import { type PagePromise, paginate } from "../pagination.js";
import { encodeQuery, type ListParams, pathId } from "../query.js";
import type { RequestOptions, Transport, WithResponse, WriteOptions } from "../transport.js";

export type DestinationListParams = ListParams<NonNullable<ListDestinationsData["query"]>>;

/** The vaults that receive your deposits. */
export class Destinations {
  readonly #transport: Transport;

  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /** Registers a vault. Then allow the assets it accepts. */
  create(body: CreateDestinationData["body"], options?: WriteOptions): Promise<WithResponse<Destination>> {
    return this.#transport.keyed((call) => createDestination({ ...call, body }), options);
  }

  get(id: string, options?: RequestOptions): Promise<WithResponse<Destination>> {
    return this.#transport.repeatable(async (call) => getDestination({ ...call, path: { id: pathId(id) } }), options);
  }

  /** Newest first. */
  list(params: DestinationListParams = {}, options?: RequestOptions): PagePromise<Destination> {
    return paginate((cursor) =>
      this.#transport.repeatable(
        async (call) =>
          listDestinations({ ...call, query: encodeQuery(cursor ? { ...params, starting_after: cursor } : params) }),
        options,
      ),
    );
  }

  /** `archived` is final. */
  update(
    id: string,
    body: UpdateDestinationData["body"],
    options?: RequestOptions,
  ): Promise<WithResponse<Destination>> {
    return this.#transport.repeatable(
      async (call) => updateDestination({ ...call, path: { id: pathId(id) }, body }),
      options,
    );
  }

  /** Deposits of the asset are credited from now on. */
  allowAsset(id: string, asset: string, options?: RequestOptions): Promise<WithResponse<Destination>> {
    return this.#transport.repeatable(
      async (call) => allowDestinationAsset({ ...call, path: { id: pathId(id), asset: pathId(asset) } }),
      options,
    );
  }

  disallowAsset(id: string, asset: string, options?: RequestOptions): Promise<WithResponse<Destination>> {
    return this.#transport.repeatable(
      async (call) => disallowDestinationAsset({ ...call, path: { id: pathId(id), asset: pathId(asset) } }),
      options,
    );
  }
}
