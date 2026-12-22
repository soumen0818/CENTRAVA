// Stellar network configuration and the startup check (stellar-integration.md §2). A process that
// talks to the chain must prove, before it does anything else, that every RPC server it was given
// is on the network it expects: a testnet indexer pointed at a mainnet RPC (or the reverse) would
// otherwise record events from the wrong chain.
import { Networks, rpc } from "@stellar/stellar-sdk";

/** The networks Centrava knows. Same names as the `STELLAR_NETWORK` environment variable. */
export const STELLAR_NETWORKS = ["local", "testnet", "mainnet"] as const;
export type StellarNetwork = (typeof STELLAR_NETWORKS)[number];

/**
 * Network passphrases, from the Stellar SDK. Centrava's environment validation keeps its own copy
 * (the core package cannot depend on this one); a test keeps the two equal.
 */
export const STELLAR_PASSPHRASES: Readonly<Record<StellarNetwork, string>> = {
  local: Networks.STANDALONE,
  testnet: Networks.TESTNET,
  mainnet: Networks.PUBLIC,
};

/** Protocol 30 brought CAP-84 muxed contract (W) addresses; older networks cannot route deposits. */
export const MIN_PROTOCOL_VERSION = 30;

/** Retention headroom below which an alert fires (~1 day of ledgers; observability runbook). */
export const DEFAULT_RETENTION_ALERT_THRESHOLD_LEDGERS = 17_280;

export interface NetworkConfig {
  readonly network: StellarNetwork;
  /** The value stored in `network` columns, e.g. `stellar:testnet`. */
  readonly id: `stellar:${StellarNetwork}`;
  readonly passphrase: string;
  /** Primary first, then fallbacks. */
  readonly rpcUrls: readonly string[];
  readonly retentionAlertThresholdLedgers: number;
}

/** Default RPC endpoints. Mainnet has none: its provider is chosen at the mainnet gate (P12). */
export const DEFAULT_RPC_URLS: Readonly<Record<StellarNetwork, readonly string[]>> = {
  local: ["http://localhost:8000/rpc"],
  testnet: ["https://soroban-testnet.stellar.org"],
  mainnet: [],
};

export function networkConfig(options: {
  readonly network: StellarNetwork;
  readonly rpcUrls?: readonly string[];
  readonly retentionAlertThresholdLedgers?: number;
}): NetworkConfig {
  const rpcUrls = options.rpcUrls ?? DEFAULT_RPC_URLS[options.network];
  if (rpcUrls.length === 0) throw new NetworkCheckError("no_rpc_url", `no RPC URL configured for ${options.network}`);
  return {
    network: options.network,
    id: `stellar:${options.network}`,
    passphrase: STELLAR_PASSPHRASES[options.network],
    rpcUrls,
    retentionAlertThresholdLedgers: options.retentionAlertThresholdLedgers ?? DEFAULT_RETENTION_ALERT_THRESHOLD_LEDGERS,
  };
}

export type NetworkCheckFailure = "no_rpc_url" | "passphrase_mismatch" | "protocol_too_old" | "unreachable";

/** Why a process must not start. Messages name the RPC by origin only (never path, query or credentials). */
export class NetworkCheckError extends Error {
  override readonly name = "NetworkCheckError";
  readonly reason: NetworkCheckFailure;

  constructor(reason: NetworkCheckFailure, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.reason = reason;
  }
}

/**
 * The part of a URL that is safe to log. RPC providers often put an API key in the path or query
 * string, or credentials before the host.
 */
export function rpcOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "<invalid URL>";
  }
}

/** What the check needs from an RPC server: the subset of `rpc.Server` it calls. */
export interface NetworkInfoClient {
  getNetwork(): Promise<{ passphrase: string; protocolVersion: string | number }>;
}

/** Plain http is accepted only for the local network (the SDK refuses it otherwise). */
export function createRpcClient(config: NetworkConfig, url: string, timeoutMs = 10_000): rpc.Server {
  return new rpc.Server(url, { allowHttp: config.network === "local", timeout: timeoutMs });
}

export interface RpcCheckResult {
  /** Origin only, safe to log. */
  readonly rpc: string;
  readonly protocolVersion: number;
}

export interface NetworkCheckResult {
  readonly network: StellarNetwork;
  readonly reachable: readonly RpcCheckResult[];
  /** Fallbacks that did not answer. Not fatal while one RPC answers; report them. */
  readonly unreachable: readonly string[];
}

/**
 * Asks every configured RPC for `getNetwork`. Throws `NetworkCheckError` when any RPC reports
 * another passphrase or a protocol older than {@link MIN_PROTOCOL_VERSION} (a misconfiguration,
 * never retried), or when no RPC answers at all. A fallback that does not answer is reported in
 * `unreachable` but does not stop the start.
 */
export async function verifyNetwork(
  config: NetworkConfig,
  clientFor: (url: string) => NetworkInfoClient = (url) => createRpcClient(config, url),
): Promise<NetworkCheckResult> {
  if (config.rpcUrls.length === 0) {
    throw new NetworkCheckError("no_rpc_url", `no RPC URL configured for ${config.network}`);
  }
  // async: a client that throws while being created (e.g. the SDK refusing http) counts as unreachable.
  const answers = await Promise.allSettled(config.rpcUrls.map(async (url) => clientFor(url).getNetwork()));

  const reachable: RpcCheckResult[] = [];
  const unreachable: string[] = [];
  let firstError: unknown;
  answers.forEach((answer, i) => {
    const origin = rpcOrigin(config.rpcUrls[i] as string);
    if (answer.status === "rejected") {
      unreachable.push(origin);
      firstError ??= answer.reason;
      return;
    }
    const { passphrase, protocolVersion } = answer.value;
    if (passphrase !== config.passphrase) {
      throw new NetworkCheckError(
        "passphrase_mismatch",
        `RPC ${origin} is on the network "${passphrase}", but ${config.network} expects "${config.passphrase}"`,
      );
    }
    // The SDK types protocolVersion as a string; the RPC sends a number (V39).
    const version = Number(protocolVersion);
    if (!Number.isInteger(version) || version < MIN_PROTOCOL_VERSION) {
      throw new NetworkCheckError(
        "protocol_too_old",
        `RPC ${origin} runs protocol ${String(protocolVersion)}; Centrava needs ${MIN_PROTOCOL_VERSION} or later (W addresses)`,
      );
    }
    reachable.push({ rpc: origin, protocolVersion: version });
  });

  if (reachable.length === 0) {
    throw new NetworkCheckError("unreachable", `no RPC for ${config.network} answered (${unreachable.join(", ")})`, {
      cause: firstError,
    });
  }
  return { network: config.network, reachable, unreachable };
}
