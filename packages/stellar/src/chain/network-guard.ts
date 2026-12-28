// Every RPC must prove its network before its first answer is used. The check at startup
// (`verifyNetwork`) cannot do this for a fallback that is away at that moment. If such a fallback
// turned out to be on another network, its pages would be empty but valid: the cursor would move on
// past real payments, and nobody would notice. Its balances would look like missing money.
import type { NetworkConfig, NetworkInfoClient } from "../network.js";
import { ChainSourceError, classifyRpcError } from "./errors.js";

/** Resolves when the RPC is on the right network; asks once, and again only after a failure. */
export type NetworkGuard = () => Promise<void>;

export function networkGuard(config: NetworkConfig, client: NetworkInfoClient, origin: string): NetworkGuard {
  let checked: Promise<void> | undefined;
  const check = async () => {
    let passphrase: unknown;
    try {
      ({ passphrase } = await client.getNetwork());
    } catch (error) {
      throw classifyRpcError(error, { rpc: origin });
    }
    if (passphrase !== config.passphrase) {
      // Retryable, so the next RPC is tried instead.
      throw new ChainSourceError("invalid_response", `${origin} is not on ${config.id}; not using it`, { rpc: origin });
    }
  };
  return () => {
    checked ??= check().catch((error: unknown) => {
      checked = undefined;
      throw error;
    });
    return checked;
  };
}
