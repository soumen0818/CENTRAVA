import { listAssets } from "../generated/sdk.gen.js";
import type { AssetList } from "../generated/types.gen.js";
import type { RequestOptions, Transport, WithResponse } from "../transport.js";

/** The assets Centrava knows on this network. */
export class Assets {
  readonly #transport: Transport;

  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /** All of them, in one answer. */
  list(options?: RequestOptions): Promise<WithResponse<AssetList>> {
    return this.#transport.repeatable((call) => listAssets(call), options);
  }
}
