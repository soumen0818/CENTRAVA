import { getException, listExceptions } from "../generated/sdk.gen.js";
import type { Exception, GetExceptionData, ListExceptionsData } from "../generated/types.gen.js";
import { type PagePromise, paginate } from "../pagination.js";
import { encodeQuery, type ListParams, pathId } from "../query.js";
import type { RequestOptions, Transport, WithResponse } from "../transport.js";

export type ExceptionListParams = ListParams<NonNullable<ListExceptionsData["query"]>>;
export type ExceptionGetParams = ListParams<NonNullable<GetExceptionData["query"]>>;

/** Things that need a person. An API key can read them; people work on them in the dashboard. */
export class Exceptions {
  readonly #transport: Transport;

  constructor(transport: Transport) {
    this.#transport = transport;
  }

  get(id: string, params: ExceptionGetParams = {}, options?: RequestOptions): Promise<WithResponse<Exception>> {
    return this.#transport.repeatable(
      async (call) => getException({ ...call, path: { id: pathId(id) }, query: encodeQuery(params) }),
      options,
    );
  }

  /** Newest first. */
  list(params: ExceptionListParams = {}, options?: RequestOptions): PagePromise<Exception> {
    return paginate((cursor) =>
      this.#transport.repeatable(
        async (call) =>
          listExceptions({ ...call, query: encodeQuery(cursor ? { ...params, starting_after: cursor } : params) }),
        options,
      ),
    );
  }
}
