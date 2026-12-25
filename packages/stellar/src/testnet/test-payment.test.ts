import { Account, Keypair, rpc, type Transaction } from "@stellar/stellar-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { networkConfig } from "../network.js";
import { encodeMuxedContract } from "../strkey/muxed-address.js";
import { type PaymentRpcClient, sendTestPayment, type TestPaymentDeps } from "./test-payment.js";

const VAULT = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const TO = encodeMuxedContract(VAULT, 8_371_926_450_012_345_678n);
const testnet = networkConfig({ network: "testnet", rpcUrls: ["https://rpc.example/?key=private"] });
const local = networkConfig({ network: "local" });

let time: number;
let sent: Transaction[];
let faucet: ReturnType<typeof vi.fn<typeof fetch>>;
beforeEach(() => {
  time = 0;
  sent = [];
  faucet = vi.fn<typeof fetch>(async () => new Response("{}"));
});

/** An RPC that accepts the payment and confirms it at the second question. */
function client(overrides: Record<string, unknown> = {}, passphrase = testnet.passphrase): PaymentRpcClient {
  let asked = 0;
  return {
    getNetwork: async () => ({ passphrase }),
    getAccount: async (address: string) => new Account(address, "1"),
    simulateTransaction: async () => SIMULATED,
    sendTransaction: async (transaction: Transaction) => {
      sent.push(transaction);
      return { status: "PENDING" };
    },
    getTransaction: async () => (asked++ === 0 ? { status: "NOT_FOUND" } : { status: "SUCCESS", ledger: 77 }),
    ...overrides,
  } as unknown as PaymentRpcClient;
}

const SIMULATED = rpc.parseRawSimulation({
  id: "1",
  latestLedger: 70,
  minResourceFee: "100",
  transactionData: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  results: [{ auth: [], xdr: "AAAAAQ==" }],
  events: [],
} as never);

const deps = (rpcClient: PaymentRpcClient, more: TestPaymentDeps = {}): TestPaymentDeps => ({
  clientFor: () => rpcClient,
  fetch: faucet,
  now: () => time,
  sleep: async (ms) => {
    time += ms;
  },
  ...more,
});
const pay = (rpcClient = client(), config = testnet) =>
  sendTestPayment(config, { to: TO, amount: 10_000_000n }, deps(rpcClient));

describe("sendTestPayment", () => {
  it("refuses mainnet before it calls anything", async () => {
    const clientFor = vi.fn();
    const mainnet = networkConfig({ network: "mainnet", rpcUrls: ["https://rpc.example"] });
    await expect(sendTestPayment(mainnet, { to: TO, amount: 1n }, { clientFor, fetch: faucet })).rejects.toMatchObject({
      reason: "mainnet_refused",
    });
    expect(clientFor).not.toHaveBeenCalled();
    expect(faucet).not.toHaveBeenCalled();
  });

  it("pays from a new account each time and says which ledger confirmed it", async () => {
    const first = await pay();
    const second = await pay();
    expect(first).toEqual({
      payer: expect.stringMatching(/^G[A-Z2-7]{55}$/),
      transactionHash: Buffer.from((sent[0] as Transaction).hash()).toString("hex"),
      ledger: 77,
    });
    expect(second.payer).not.toBe(first.payer);
    expect(sent[0]?.source).toBe(first.payer);
    // Signed by the payer, and only valid for a minute.
    const transaction = sent[0] as Transaction;
    const signature = transaction.signatures[0]?.signature.value as Uint8Array;
    expect(Keypair.fromPublicKey(first.payer).verify(transaction.hash(), signature)).toBe(true);
    const validFor = Number(transaction.timeBounds?.maxTime) - Date.now() / 1000;
    expect(validFor).toBeLessThanOrEqual(60);
  });

  it("asks only the network's own friendbot", async () => {
    await pay();
    await pay(client({}, local.passphrase), local);
    const urls = faucet.mock.calls.map(([url]) => new URL(String(url)));
    expect(urls.map((url) => url.origin + url.pathname)).toEqual([
      "https://friendbot.stellar.org/",
      "http://localhost:8000/friendbot",
    ]);
  });

  it("never uses an RPC on another network", async () => {
    await expect(pay(client({}, "Public Global Stellar Network ; September 2015"))).rejects.toMatchObject({
      reason: "network_unavailable",
    });
    expect(faucet).not.toHaveBeenCalled();
  });

  it("says when friendbot refuses, without the RPC's private address", async () => {
    faucet.mockResolvedValue(new Response("busy", { status: 429 }));
    await expect(pay()).rejects.toMatchObject({
      reason: "faucet_unavailable",
      message: "https://friendbot.stellar.org answered HTTP 429",
    });
    faucet.mockResolvedValue(new Response("{}"));
    const error = await pay(client({ getAccount: async () => Promise.reject(new Error("no")) })).catch((e) => e);
    expect(error).toMatchObject({ reason: "network_unavailable", message: "https://rpc.example did not answer" });
  });

  it("reports a refused payment, in the simulation, on sending and on the network", async () => {
    for (const refusal of [
      { simulateTransaction: async () => ({ error: "HostError: Error(Contract, #6)", events: [] }) },
      { sendTransaction: async () => ({ status: "ERROR" }) },
      { getTransaction: async () => ({ status: "FAILED", ledger: 77 }) },
    ]) {
      await expect(pay(client(refusal))).rejects.toMatchObject({ reason: "payment_refused" });
    }
  });

  it("returns without a ledger when the confirmation takes too long", async () => {
    const receipt = await pay(client({ getTransaction: async () => ({ status: "NOT_FOUND" }) }));
    expect(receipt).toMatchObject({ ledger: null, transactionHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(time).toBeLessThanOrEqual(25_000);
  });

  it("looks the payment up when the answer to sending it was lost", async () => {
    const lost = { sendTransaction: async () => Promise.reject(new Error("socket hang up")) };
    expect((await pay(client(lost))).ledger).toBe(77);
    await expect(pay(client({ ...lost, getTransaction: async () => ({ status: "NOT_FOUND" }) }))).rejects.toMatchObject(
      { reason: "network_unavailable" },
    );
  });

  it("refuses a bad address or amount without repeating it", async () => {
    const secret = Keypair.random().secret();
    const error = await sendTestPayment(testnet, { to: secret, amount: 1n }, deps(client())).catch((e) => e);
    expect(error).toMatchObject({ reason: "invalid_payment" });
    expect(String(error)).not.toContain(secret);
    await expect(sendTestPayment(testnet, { to: TO, amount: 0n }, deps(client()))).rejects.toMatchObject({
      reason: "invalid_payment",
    });
  });
});
