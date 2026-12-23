// What the API asks the Stellar network when a destination is registered (P5-T08): the latest
// ledger (it becomes `watch_from_ledger`) and what code runs at the address. Read-only: the API
// never signs or submits anything (non-custodial).
import {
  type ContractExecutable,
  classifyRpcError,
  contractExecutable,
  createRpcClient,
  type LedgerEntriesClient,
  type NetworkConfig,
  type NetworkInfoClient,
  networkConfig,
  rpcOrigin,
  type StellarNetwork,
} from "@centrava/stellar";
import { Logger } from "@nestjs/common";
import type { ApiEnv } from "../config/env.js";
import { ApiError } from "../http/api-error.js";

export interface ContractProbe {
  /** The RPC's latest ledger, read before the contract. */
  readonly latestLedger: number;
  readonly executable: ContractExecutable;
}

export interface ChainReader {
  /** The network this reader is connected to, e.g. `stellar:testnet`. */
  readonly networkId: NetworkConfig["id"];
  probeContract(contractId: string): Promise<ContractProbe>;
}

export const CHAIN_READER = Symbol("centrava:chain-reader");

/** The subset of the SDK's `rpc.Server` the reader calls. */
export type ProbeClient = NetworkInfoClient &
  LedgerEntriesClient & { getLatestLedger(): Promise<{ sequence: number }> };

/** Per RPC call, shorter than the indexer's: a person is waiting for the answer. */
const RPC_TIMEOUT_MS = 5_000;

/**
 * Asks the configured RPC servers in order (primary first) and uses the first that answers. Each
 * server must first prove it is on the expected network (passphrase), once per process: a testnet
 * API pointed at a mainnet RPC would otherwise accept contracts of the wrong chain.
 */
export class RpcChainReader implements ChainReader {
  private readonly logger = new Logger("StellarRpc");
  private readonly verified = new Set<string>();
  readonly networkId: NetworkConfig["id"];

  constructor(
    private readonly config: NetworkConfig,
    private readonly clientFor: (url: string) => ProbeClient = (url) => createRpcClient(config, url, RPC_TIMEOUT_MS),
  ) {
    this.networkId = config.id;
  }

  static fromEnv(env: Pick<ApiEnv, "STELLAR_NETWORK" | "STELLAR_RPC_URLS">): RpcChainReader {
    return new RpcChainReader(
      networkConfig({ network: env.STELLAR_NETWORK as StellarNetwork, rpcUrls: env.STELLAR_RPC_URLS }),
    );
  }

  async probeContract(contractId: string): Promise<ContractProbe> {
    for (const url of this.config.rpcUrls) {
      // Logs name the origin only: providers put API keys in paths and query strings.
      const rpc = rpcOrigin(url);
      try {
        const client = this.clientFor(url);
        if (!this.verified.has(url)) {
          const { passphrase } = await client.getNetwork();
          if (passphrase !== this.config.passphrase) {
            this.logger.error({ rpc, expected: this.config.network }, "RPC is on another network; not using it");
            continue;
          }
          this.verified.add(url);
        }
        const latestLedger = (await client.getLatestLedger()).sequence;
        const executable = await contractExecutable(client, contractId);
        return { latestLedger, executable };
      } catch (error) {
        const failure = classifyRpcError(error, { rpc });
        this.logger.warn({ rpc, kind: failure.kind }, `RPC call failed: ${failure.message}`);
      }
    }
    throw new ApiError("service_unavailable", "The Stellar network could not be reached. Retry in a moment.");
  }
}

/**
 * The network an environment uses on this server. One API process serves one network: testnet
 * (or the local network in development) for the testnet environment, mainnet only after the
 * mainnet gate (P12). Requests for the other environment are refused.
 */
export function networkOf(reader: Pick<ChainReader, "networkId">, environment: "testnet" | "mainnet") {
  const servesMainnet = reader.networkId === "stellar:mainnet";
  if ((environment === "mainnet") !== servesMainnet) {
    throw new ApiError(
      "environment_disabled",
      `This Centrava server is connected to ${reader.networkId}, so it serves the ${servesMainnet ? "mainnet" : "testnet"} environment only.`,
    );
  }
  return reader.networkId;
}
