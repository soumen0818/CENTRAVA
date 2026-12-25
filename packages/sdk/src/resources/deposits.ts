import { getDeposit, listDeposits, listDepositTotals } from "../generated/sdk.gen.js";
import type {
  Deposit,
  DepositTotalList,
  GetDepositData,
  ListDepositsData,
  ListDepositTotalsData,
} from "../generated/types.gen.js";
import { type PagePromise, paginate } from "../pagination.js";
import { encodeQuery, type ListParams, pathId } from "../query.js";
import type { RequestOptions, Transport, WithResponse } from "../transport.js";

export type DepositListParams = ListParams<NonNullable<ListDepositsData["query"]>>;
export type DepositGetParams = ListParams<NonNullable<GetDepositData["query"]>>;
export interface DepositTotalParams {
  created: { gte: Date | string; lt?: Date | string };
  destination?: ListDepositTotalsData["query"]["destination"] & string;
  /** Splits the totals by hour or day (UTC); one without deposits is left out. */
  interval?: "hour" | "day";
}

/** Payments that arrived at your vaults. */
export class Deposits {
  readonly #transport: Transport;

  constructor(transport: Transport) {
    this.#transport = transport;
  }

  get(id: string, params: DepositGetParams = {}, options?: RequestOptions): Promise<WithResponse<Deposit>> {
    return this.#transport.repeatable(
      async (call) => getDeposit({ ...call, path: { id: pathId(id) }, query: encodeQuery(params) }),
      options,
    );
  }

  /** Newest first. */
  list(params: DepositListParams = {}, options?: RequestOptions): PagePromise<Deposit> {
    return paginate((cursor) =>
      this.#transport.repeatable(
        async (call) =>
          listDeposits({ ...call, query: encodeQuery(cursor ? { ...params, starting_after: cursor } : params) }),
        options,
      ),
    );
  }

  /** Exact sums per asset and status over a period. Assets are never added together. */
  totals(params: DepositTotalParams, options?: RequestOptions): Promise<WithResponse<DepositTotalList>> {
    return this.#transport.repeatable(
      async (call) => listDepositTotals({ ...call, query: encodeQuery(params) }),
      options,
    );
  }
}
