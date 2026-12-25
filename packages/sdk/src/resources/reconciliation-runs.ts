import { createReconciliationRun, getReconciliationRun, listReconciliationRuns } from "../generated/sdk.gen.js";
import type {
  CreateReconciliationRunData,
  ListReconciliationRunsData,
  ReconciliationRun,
  ReconciliationRunWithResults,
} from "../generated/types.gen.js";
import { type PagePromise, paginate } from "../pagination.js";
import { encodeQuery, type ListParams, pathId } from "../query.js";
import type { RequestOptions, Transport, WithResponse, WriteOptions } from "../transport.js";

export type ReconciliationRunListParams = ListParams<NonNullable<ListReconciliationRunsData["query"]>>;

/** Compares what the network holds with the ledger. It only reads. */
export class ReconciliationRuns {
  readonly #transport: Transport;

  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /** Starts a run and returns at once with `status: "running"`. `{}` compares everything. */
  create(body: CreateReconciliationRunData["body"], options?: WriteOptions): Promise<WithResponse<ReconciliationRun>> {
    return this.#transport.keyed((call) => createReconciliationRun({ ...call, body }), options);
  }

  /** With its results once it has finished. `incomplete` and `failed` compared nothing: neither is a match. */
  get(id: string, options?: RequestOptions): Promise<WithResponse<ReconciliationRunWithResults>> {
    return this.#transport.repeatable(
      async (call) => getReconciliationRun({ ...call, path: { id: pathId(id) } }),
      options,
    );
  }

  /** Newest first. */
  list(params: ReconciliationRunListParams = {}, options?: RequestOptions): PagePromise<ReconciliationRun> {
    return paginate((cursor) =>
      this.#transport.repeatable(
        async (call) =>
          listReconciliationRuns({
            ...call,
            query: encodeQuery(cursor ? { ...params, starting_after: cursor } : params),
          }),
        options,
      ),
    );
  }
}
