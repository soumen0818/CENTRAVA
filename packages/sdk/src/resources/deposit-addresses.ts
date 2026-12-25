import {
  createDepositAddress,
  disableDepositAddress,
  getDepositAddress,
  listDepositAddresses,
  sendTestDeposit,
} from "../generated/sdk.gen.js";
import type {
  CreateDepositAddressData,
  DepositAddress,
  ListDepositAddressesData,
  TestDeposit,
} from "../generated/types.gen.js";
import { type PagePromise, paginate } from "../pagination.js";
import { encodeQuery, type ListParams, pathId } from "../query.js";
import type { RequestOptions, Transport, WithResponse, WriteOptions } from "../transport.js";

export type DepositAddressListParams = ListParams<NonNullable<ListDepositAddressesData["query"]>>;

/** One address per customer and vault: whatever arrives there is theirs. */
export class DepositAddresses {
  readonly #transport: Transport;

  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /** The customer's active address on this vault: a new one (201), or the one they already have (200). */
  create(body: CreateDepositAddressData["body"], options?: WriteOptions): Promise<WithResponse<DepositAddress>> {
    return this.#transport.keyed((call) => createDepositAddress({ ...call, body }), options);
  }

  get(id: string, options?: RequestOptions): Promise<WithResponse<DepositAddress>> {
    return this.#transport.repeatable(
      async (call) => getDepositAddress({ ...call, path: { id: pathId(id) } }),
      options,
    );
  }

  /** Newest first. */
  list(params: DepositAddressListParams = {}, options?: RequestOptions): PagePromise<DepositAddress> {
    return paginate((cursor) =>
      this.#transport.repeatable(
        async (call) =>
          listDepositAddresses({
            ...call,
            query: encodeQuery(cursor ? { ...params, starting_after: cursor } : params),
          }),
        options,
      ),
    );
  }

  /** Final. Later payments to it are recorded as unmatched. */
  disable(id: string, options?: WriteOptions): Promise<WithResponse<DepositAddress>> {
    return this.#transport.keyed(async (call) => disableDepositAddress({ ...call, path: { id: pathId(id) } }), options);
  }

  /**
   * Testnet only: Centrava pays 1 test XLM to the address, from an account made for it. Takes up to 25
   * seconds. Not repeated after a lost answer, because each call is one more payment.
   */
  sendTest(id: string, options?: RequestOptions): Promise<WithResponse<TestDeposit>> {
    return this.#transport.once(async (call) => sendTestDeposit({ ...call, path: { id: pathId(id) } }), options);
  }
}
