import {
  createCustomer,
  getCustomer,
  listCustomerBalances,
  listCustomers,
  updateCustomer,
} from "../generated/sdk.gen.js";
import type {
  BalanceList,
  CreateCustomerData,
  Customer,
  ListCustomerBalancesData,
  ListCustomersData,
  UpdateCustomerData,
} from "../generated/types.gen.js";
import { type PagePromise, paginate } from "../pagination.js";
import { encodeQuery, type ListParams, pathId } from "../query.js";
import type { RequestOptions, Transport, WithResponse, WriteOptions } from "../transport.js";

export type CustomerListParams = ListParams<NonNullable<ListCustomersData["query"]>>;
export type CustomerBalanceParams = ListParams<NonNullable<ListCustomerBalancesData["query"]>>;

/** Your customers, by your own IDs (`external_ref`). */
export class Customers {
  readonly #transport: Transport;

  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /** Throws `ConflictError` (`external_ref_taken`) when you already created this customer. */
  create(body: CreateCustomerData["body"], options?: WriteOptions): Promise<WithResponse<Customer>> {
    return this.#transport.keyed((call) => createCustomer({ ...call, body }), options);
  }

  get(id: string, options?: RequestOptions): Promise<WithResponse<Customer>> {
    return this.#transport.repeatable(async (call) => getCustomer({ ...call, path: { id: pathId(id) } }), options);
  }

  /** Newest first. `external_ref` finds one by your own ID. */
  list(params: CustomerListParams = {}, options?: RequestOptions): PagePromise<Customer> {
    return paginate((cursor) =>
      this.#transport.repeatable(
        async (call) =>
          listCustomers({ ...call, query: encodeQuery(cursor ? { ...params, starting_after: cursor } : params) }),
        options,
      ),
    );
  }

  /** `metadata` replaces all of it. */
  update(id: string, body: UpdateCustomerData["body"], options?: RequestOptions): Promise<WithResponse<Customer>> {
    return this.#transport.repeatable(
      async (call) => updateCustomer({ ...call, path: { id: pathId(id) }, body }),
      options,
    );
  }

  /** What you owe this customer, per asset, from the ledger. */
  balances(
    id: string,
    params: CustomerBalanceParams = {},
    options?: RequestOptions,
  ): Promise<WithResponse<BalanceList>> {
    return this.#transport.repeatable(
      async (call) => listCustomerBalances({ ...call, path: { id: pathId(id) }, query: encodeQuery(params) }),
      options,
    );
  }
}
