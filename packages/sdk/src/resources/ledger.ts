import { getJournalEntry, listBalances, listJournalEntries } from "../generated/sdk.gen.js";
import type {
  DestinationBalanceList,
  JournalEntry,
  ListBalancesData,
  ListJournalEntriesData,
} from "../generated/types.gen.js";
import { type PagePromise, paginate } from "../pagination.js";
import { encodeQuery, type ListParams, pathId } from "../query.js";
import type { RequestOptions, Transport, WithResponse } from "../transport.js";

export type BalanceParams = ListParams<NonNullable<ListBalancesData["query"]>>;
export type JournalEntryListParams = ListParams<NonNullable<ListJournalEntriesData["query"]>>;

/** The double-entry ledger: what your vaults hold, and every entry behind it. */
export class Ledger {
  readonly #transport: Transport;

  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /** Per vault and asset. For one customer, use `customers.balances`. */
  balances(params: BalanceParams = {}, options?: RequestOptions): Promise<WithResponse<DestinationBalanceList>> {
    return this.#transport.repeatable(async (call) => listBalances({ ...call, query: encodeQuery(params) }), options);
  }

  getEntry(id: string, options?: RequestOptions): Promise<WithResponse<JournalEntry>> {
    return this.#transport.repeatable(async (call) => getJournalEntry({ ...call, path: { id: pathId(id) } }), options);
  }

  /** Newest first. */
  listEntries(params: JournalEntryListParams = {}, options?: RequestOptions): PagePromise<JournalEntry> {
    return paginate((cursor) =>
      this.#transport.repeatable(
        async (call) =>
          listJournalEntries({ ...call, query: encodeQuery(cursor ? { ...params, starting_after: cursor } : params) }),
        options,
      ),
    );
  }
}
