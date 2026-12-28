// Reads what an address really holds, for reconciliation (stellar-integration.md §7).
//
// The token contract's own `balance(holder)` is run in a simulation: nothing is signed, sent or
// paid. The answer names the ledger it is true for, and that number matters as much as the
// balance: the caller compares it with ledger postings up to the same ledger.
//
// A read that fails is always an error, never a balance of 0: a false 0 would look like stolen funds.
import { DomainError } from "@centrava/core";
import { Account, Address, Operation, type rpc, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { createRpcClient, type NetworkConfig, rpcOrigin } from "../network.js";
import { addressKind } from "../strkey/muxed-address.js";
import { ChainSourceError, classifyRpcError } from "./errors.js";
import { type NetworkGuard, networkGuard } from "./network-guard.js";
import { type RetryOptions, withRetry } from "./retry.js";
import { isLedger, isRecord } from "./rpc-event-source.js";

export interface BalanceRequest {
  /**
   * The token's contract (C…). Only pass one verified with `verifySacContractId`: any other
   * contract can answer whatever it likes.
   */
  readonly tokenContractId: string;
  /** Who holds the tokens: a contract (C…) or an account (G…), never a W… or M… address. */
  readonly holder: string;
}

export interface ChainBalance {
  /** Raw units, never negative. */
  readonly balance: bigint;
  /** The balance includes every transaction up to and including this ledger, and none after it. */
  readonly ledger: number;
  /** Origin of the RPC that answered. */
  readonly rpc: string;
}

export interface ChainBalanceReader {
  /** e.g. `stellar:testnet`. */
  readonly network: string;
  readBalance(request: BalanceRequest): Promise<ChainBalance>;
}

/** The part of the SDK `rpc.Server` this reader uses (a fake chain implements it in tests). */
export interface SimulationRpcClient {
  _simulateTransaction(
    transaction: Parameters<rpc.Server["_simulateTransaction"]>[0],
  ): Promise<rpc.Api.RawSimulateTransactionResponse>;
}

export interface BalanceRpcEndpoint {
  /** Safe to log: scheme and host only. */
  readonly origin: string;
  readonly client: SimulationRpcClient;
  /** Awaited before every call; rejects while the RPC has not proved its network. */
  readonly guard?: NetworkGuard;
}

// A transaction needs a source account, but a simulation does not check that it exists. This one is
// 32 zero bytes: nobody has its key, and nothing is ever sent from it.
const NOBODY = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

// The contract ran and refused, e.g. `HostError: Error(Contract, #6)`. Only the code is kept.
const HOST_ERROR_PATTERN = /^HostError: (Error\([A-Za-z]+, #?[A-Za-z0-9]+\))/;

function checkAddress(value: string, kinds: readonly string[], field: string, message: string): void {
  if (!kinds.includes(addressKind(value) ?? "")) {
    throw new DomainError("validation_failed", message, { details: { field, reason: "invalid_address" } });
  }
}

function checkedBalance(answer: unknown, rpcName: string): ChainBalance {
  const invalid = (problem: string) =>
    new ChainSourceError("invalid_response", `${rpcName} sent an invalid simulateTransaction answer: ${problem}`, {
      rpc: rpcName,
    });
  if (!isRecord(answer)) throw invalid("not an object");
  const { error, results, latestLedger } = answer;
  if (error !== undefined) {
    const hostError = typeof error === "string" ? HOST_ERROR_PATTERN.exec(error)?.[1] : undefined;
    if (hostError === undefined) {
      throw new ChainSourceError("unavailable", `${rpcName} could not run the simulation`, { rpc: rpcName });
    }
    throw new ChainSourceError("simulation_failed", `the token contract refused balance(): ${hostError}`, {
      rpc: rpcName,
      hostError,
    });
  }
  if (!isLedger(latestLedger)) throw invalid("latest ledger is malformed");
  if (!Array.isArray(results) || results.length !== 1) throw invalid("expected one result");
  const result: unknown = results[0];
  if (!isRecord(result) || typeof result["xdr"] !== "string") throw invalid("the result is not XDR");
  let value: xdr.ScVal;
  try {
    value = xdr.ScVal.fromXdr(result["xdr"], "base64");
  } catch {
    throw invalid("the result is not XDR");
  }
  if (value.type !== "scvI128") throw invalid("the balance is not an i128");
  const balance = (value.i128.hi << 64n) | value.i128.lo;
  if (balance < 0n) throw invalid("the balance is negative");
  return { balance, ledger: latestLedger, rpc: rpcName };
}

export class RpcBalanceReader implements ChainBalanceReader {
  readonly network: string;
  readonly #passphrase: string;
  readonly #endpoints: readonly BalanceRpcEndpoint[];
  readonly #retry: RetryOptions;

  constructor(
    network: { readonly id: string; readonly passphrase: string },
    endpoints: readonly BalanceRpcEndpoint[],
    retry: RetryOptions = {},
  ) {
    if (endpoints.length === 0) throw new RangeError("at least one RPC endpoint is required");
    this.network = network.id;
    this.#passphrase = network.passphrase;
    this.#endpoints = [...endpoints];
    this.#retry = retry;
  }

  async readBalance({ tokenContractId, holder }: BalanceRequest): Promise<ChainBalance> {
    checkAddress(tokenContractId, ["contract"], "tokenContractId", "token contract must be a contract address (C…)");
    checkAddress(holder, ["contract", "account"], "holder", "holder must be a contract (C…) or an account (G…)");
    const transaction = new TransactionBuilder(new Account(NOBODY, "0"), {
      fee: "100",
      networkPassphrase: this.#passphrase,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: tokenContractId,
          function: "balance",
          args: [new Address(holder).toScVal()],
        }),
      )
      .setTimeout(0)
      .build();

    // Attempt n goes to endpoint n mod count: the primary first, then each fallback in turn.
    return withRetry(async (attempt) => {
      const { origin, client, guard } = this.#endpoints[attempt % this.#endpoints.length] as BalanceRpcEndpoint;
      await guard?.();
      let answer: unknown;
      try {
        answer = await client._simulateTransaction(transaction);
      } catch (error) {
        throw classifyRpcError(error, { rpc: origin });
      }
      return checkedBalance(answer, origin);
    }, this.#retry);
  }
}

/** An RpcBalanceReader over the network's configured RPC URLs (primary first). */
export function createRpcBalanceReader(
  config: NetworkConfig,
  options: { readonly timeoutMs?: number; readonly retry?: RetryOptions } = {},
): RpcBalanceReader {
  const endpoints = config.rpcUrls.map((url) => {
    const origin = rpcOrigin(url);
    const client = createRpcClient(config, url, options.timeoutMs);
    return { origin, client, guard: networkGuard(config, client, origin) };
  });
  return new RpcBalanceReader(config, endpoints, options.retry);
}
