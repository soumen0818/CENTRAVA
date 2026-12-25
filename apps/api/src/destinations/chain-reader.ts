// What the API asks the Stellar network: when a destination is registered (P5-T08), the latest
// ledger (it becomes `watch_from_ledger`) and what code runs at the address; for the indexer status
// (P5-T11), the latest ledger alone. Read-only: the
// API signs nothing for anybody (non-custodial); its own play-money payer is in customers/test-payer.ts.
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
  /** The network's latest ledger, or null when no RPC answered (never throws for that). */
  readLatestLedger(): Promise<number | null>;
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
    const probe = await this.firstAnswer(async (client) => {
      const latestLedger = (await client.getLatestLedger()).sequence;
      const executable = await contractExecutable(client, contractId);
      return { latestLedger, executable };
    });
    if (probe === undefined) {
      throw new ApiError("service_unavailable", "The Stellar network could not be reached. Retry in a moment.");
    }
    return probe;
  }

  async readLatestLedger(): Promise<number | null> {
    return (await this.firstAnswer(async (client) => (await client.getLatestLedger()).sequence)) ?? null;
  }

  /** Runs `call` on the first verified RPC that answers; undefined when none did. */
  private async firstAnswer<T>(call: (client: ProbeClient) => Promise<T>): Promise<T | undefined> {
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
        return await call(client);
      } catch (error) {
        const failure = classifyRpcError(error, { rpc });
        this.logger.warn({ rpc, kind: failure.kind }, `RPC call failed: ${failure.message}`);
      }
    }
    return undefined;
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
