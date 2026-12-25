import { getAuthContext, getIndexerStatus, getOrganization } from "../generated/sdk.gen.js";
import type { AuthContext, IndexerStatus, Organization } from "../generated/types.gen.js";
import type { RequestOptions, Transport, WithResponse } from "../transport.js";

/** What the API key belongs to, and how fresh the data is. */
export class Account {
  readonly #transport: Transport;

  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /** The organization, environment and permissions of the API key. A good first call. */
  whoami(options?: RequestOptions): Promise<WithResponse<AuthContext>> {
    return this.#transport.repeatable((call) => getAuthContext(call), options);
  }

  organization(options?: RequestOptions): Promise<WithResponse<Organization>> {
    return this.#transport.repeatable((call) => getOrganization(call), options);
  }

  /** Up to which ledger deposits are recorded. While it is `behind`, a new payment appears later. */
  indexerStatus(options?: RequestOptions): Promise<WithResponse<IndexerStatus>> {
    return this.#transport.repeatable((call) => getIndexerStatus(call), options);
  }
}
