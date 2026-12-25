// A play-money payment to a deposit address, for trying Centrava out (P9-T04, ADR-0021).
//
// The payer is a new account every time: its key is made here, funded by friendbot (the test
// networks' free faucet), signs one payment and is then forgotten. It is never returned, stored or
// logged, and never controls anything but free test XLM, so Centrava still holds no key that moves
// anyone's funds (ADR-0003). Mainnet is refused before anything else happens.
import { Address, BASE_FEE, Keypair, nativeToScVal, Operation, rpc, TransactionBuilder } from "@stellar/stellar-sdk";
import { deriveSacContractId, nativeAsset } from "../assets/stellar-asset-contract.js";
import { defaultSleep } from "../chain/retry.js";
import { createRpcClient, type NetworkConfig, rpcOrigin } from "../network.js";
import { addressKind } from "../strkey/muxed-address.js";

export type TestPaymentFailure =
  /** Asked for on mainnet: always a bug. */
  | "mainnet_refused"
  /** Not a Stellar address, or not a positive amount. */
  | "invalid_payment"
  /** No RPC on the right network answered, or it stopped answering before the payment was sent. */
  | "network_unavailable"
  /** Friendbot did not fund the payer. */
  | "faucet_unavailable"
  /** The network refused the payment itself. No money moved. */
  | "payment_refused";

/** Messages are safe to log: they name servers by origin only and never hold a key. */
export class TestPaymentError extends Error {
  override readonly name = "TestPaymentError";
  readonly reason: TestPaymentFailure;

  constructor(reason: TestPaymentFailure, message: string) {
    super(message);
    this.reason = reason;
  }
}

export interface TestPayment {
  /** Where the money goes: normally a customer's `W…` address. */
  readonly to: string;
  /** Raw units of XLM (7 decimals). */
  readonly amount: bigint;
}

export interface TestPaymentReceipt {
  /** The throwaway account that paid (`G…`). */
  readonly payer: string;
  readonly transactionHash: string;
  /** Null when the network took the payment but had not confirmed it in time. It may still arrive. */
  readonly ledger: number | null;
}

/** The subset of the SDK's `rpc.Server` a payment needs. */
export type PaymentRpcClient = Pick<
  rpc.Server,
  "getNetwork" | "getAccount" | "simulateTransaction" | "sendTransaction" | "getTransaction"
>;

export interface TestPaymentDeps {
  readonly clientFor?: (url: string) => PaymentRpcClient;
  readonly fetch?: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
  /** For everything together. The default stays under the dashboard's 30 s limit on a request. */
  readonly timeoutMs?: number;
}

const RPC_TIMEOUT_MS = 5_000;
const DEFAULT_TIMEOUT_MS = 25_000;
const POLL_MS = 1_000;
/** After this the network can no longer accept the transaction, so a lost one never pays late. */
const VALID_FOR_SECONDS = 60;

/** Test XLM's token contract on a network: what a test payment is made in. */
export function testPaymentAssetContract(config: Pick<NetworkConfig, "passphrase">): string {
  return deriveSacContractId(nativeAsset(), config.passphrase);
}

/** Fixed per network, not taken from the RPC's answer: a server must not choose what we call. */
function friendbotUrl(config: NetworkConfig, rpcUrl: string, address: string): URL {
  const url = config.network === "local" ? new URL("/friendbot", rpcUrl) : new URL("https://friendbot.stellar.org/");
  url.searchParams.set("addr", address);
  return url;
}

export async function sendTestPayment(
  config: NetworkConfig,
  payment: TestPayment,
  deps: TestPaymentDeps = {},
): Promise<TestPaymentReceipt> {
  if (config.network === "mainnet") {
    throw new TestPaymentError("mainnet_refused", "test payments never run on mainnet");
  }
  // The address is not repeated: somebody may have pasted a secret key.
  if (addressKind(payment.to) === null) throw new TestPaymentError("invalid_payment", "not a Stellar address");
  if (typeof payment.amount !== "bigint" || payment.amount <= 0n) {
    throw new TestPaymentError("invalid_payment", "the amount must be a positive bigint");
  }
  const clientFor = deps.clientFor ?? ((url: string) => createRpcClient(config, url, RPC_TIMEOUT_MS));
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? Date.now;
  const deadline = now() + (deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  /** Asks again until there is an answer or the time is up; a failed call counts as no answer yet. */
  const poll = async <T>(ask: () => Promise<T | undefined>): Promise<T | undefined> => {
    for (;;) {
      const answer = await ask().catch(() => undefined);
      if (answer !== undefined || now() + POLL_MS >= deadline) return answer;
      await sleep(POLL_MS);
    }
  };

  const { client, url } = await firstOnNetwork(config, clientFor);
  const unavailable = () => new TestPaymentError("network_unavailable", `${rpcOrigin(url)} did not answer`);

  const payer = Keypair.random();
  await fund(friendbotUrl(config, url, payer.publicKey()), deps.fetch ?? fetch, deadline - now());
  // Friendbot answers when its transaction is in a ledger; the RPC can be a moment behind.
  const account = await poll(() => client.getAccount(payer.publicKey()));
  if (account === undefined) throw unavailable();

  const transfer = Operation.invokeContractFunction({
    contract: testPaymentAssetContract(config),
    function: "transfer",
    args: [
      new Address(payer.publicKey()).toScVal(),
      new Address(payment.to).toScVal(),
      nativeToScVal(payment.amount, { type: "i128" }),
    ],
  });
  const draft = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: config.passphrase })
    .addOperation(transfer)
    .setTimeout(VALID_FOR_SECONDS)
    .build();

  const simulation = await client.simulateTransaction(draft).catch(() => {
    throw unavailable();
  });
  if (!rpc.Api.isSimulationSuccess(simulation)) {
    throw new TestPaymentError("payment_refused", "the token contract refused the payment in the simulation");
  }
  const transaction = rpc.assembleTransaction(draft, simulation).build();
  transaction.sign(payer);

  const transactionHash = Buffer.from(transaction.hash()).toString("hex");
  // A lost answer does not mean a lost payment, so the hash decides: it is looked up below.
  const sent = await client.sendTransaction(transaction).catch(() => undefined);
  if (sent?.status === "ERROR") throw new TestPaymentError("payment_refused", "the network rejected the payment");
  if (sent?.status === "TRY_AGAIN_LATER") {
    throw new TestPaymentError("network_unavailable", "the network is too busy for a payment");
  }
  const result = await poll(async () => {
    const found = await client.getTransaction(transactionHash);
    return found.status === "NOT_FOUND" ? undefined : found;
  });
  if (result?.status === "FAILED") throw new TestPaymentError("payment_refused", "the payment failed on the network");
  if (result === undefined && sent === undefined) throw unavailable();
  return { payer: payer.publicKey(), transactionHash, ledger: result?.ledger ?? null };
}

/** The first RPC that answers and proves it is on the expected network. */
async function firstOnNetwork(config: NetworkConfig, clientFor: (url: string) => PaymentRpcClient) {
  for (const url of config.rpcUrls) {
    try {
      const client = clientFor(url);
      if ((await client.getNetwork()).passphrase === config.passphrase) return { client, url };
    } catch {
      // The next one may answer.
    }
  }
  throw new TestPaymentError("network_unavailable", `no RPC for ${config.network} answered`);
}

async function fund(url: URL, request: typeof fetch, timeoutMs: number): Promise<void> {
  let status: number;
  try {
    const response = await request(url, { method: "POST", signal: AbortSignal.timeout(Math.max(1, timeoutMs)) });
    await response.body?.cancel();
    if (response.ok) return;
    status = response.status;
  } catch {
    throw new TestPaymentError("faucet_unavailable", `${url.origin} did not answer`);
  }
  throw new TestPaymentError("faucet_unavailable", `${url.origin} answered HTTP ${status}`);
}
