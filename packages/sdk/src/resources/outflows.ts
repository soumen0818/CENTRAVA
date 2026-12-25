import { getOutflow, listOutflows } from "../generated/sdk.gen.js";
import type { GetOutflowData, ListOutflowsData, Outflow } from "../generated/types.gen.js";
import { type PagePromise, paginate } from "../pagination.js";
import { encodeQuery, type ListParams, pathId } from "../query.js";
import type { RequestOptions, Transport, WithResponse } from "../transport.js";

export type OutflowListParams = ListParams<NonNullable<ListOutflowsData["query"]>>;
export type OutflowGetParams = ListParams<NonNullable<GetOutflowData["query"]>>;

/** Payments that left your vaults. */
export class Outflows {
  readonly #transport: Transport;

  constructor(transport: Transport) {
    this.#transport = transport;
  }

  get(id: string, params: OutflowGetParams = {}, options?: RequestOptions): Promise<WithResponse<Outflow>> {
    return this.#transport.repeatable(
      async (call) => getOutflow({ ...call, path: { id: pathId(id) }, query: encodeQuery(params) }),
      options,
    );
  }

  /** Newest first. */
  list(params: OutflowListParams = {}, options?: RequestOptions): PagePromise<Outflow> {
    return paginate((cursor) =>
      this.#transport.repeatable(
        async (call) =>
          listOutflows({ ...call, query: encodeQuery(cursor ? { ...params, starting_after: cursor } : params) }),
        options,
      ),
    );
  }
}
