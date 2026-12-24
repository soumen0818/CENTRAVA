import { isDomainError } from "@centrava/core";
import { nativeToScVal, type xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { CTEST_SAC, SENDER, VAULT } from "../../test/fixtures/synthetic-events.js";
import { STELLAR_PASSPHRASES } from "../network.js";
import { encodeMuxedAccount, encodeMuxedContract } from "../strkey/muxed-address.js";
import { FakeBalanceReader, FakeChain, fakeTransferEvent } from "../testing/fake-chain.js";
import { isChainSourceError } from "./errors.js";
import { RpcBalanceReader, type SimulationRpcClient } from "./rpc-balance-reader.js";

const NETWORK = { id: "stellar:testnet", passphrase: STELLAR_PASSPHRASES.testnet };
const READ = { tokenContractId: CTEST_SAC, holder: VAULT };
const I128_MAX = (1n << 127n) - 1n;

const i128 = (value: bigint) => nativeToScVal(value, { type: "i128" });
const answer = (value: xdr.ScVal, latestLedger: unknown = 500) => ({
  id: "1",
  latestLedger,
  results: [{ auth: [], xdr: value.toXdr("base64") }],
});

/** Answers in turn; the last answer repeats. */
function client(...answers: unknown[]): SimulationRpcClient & { calls: number } {
  return {
    calls: 0,
    async _simulateTransaction() {
      const next = answers[Math.min(this.calls++, answers.length - 1)];
      if (next instanceof Error) throw next;
      return next as never;
    },
  };
}

const readerOf = (...clients: SimulationRpcClient[]) =>
  new RpcBalanceReader(
    NETWORK,
    clients.map((c, i) => ({ origin: `https://rpc${i}.example`, client: c })),
    { sleep: async () => undefined, maxAttempts: 3 },
  );

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error("expected a failure");
    },
    (error: unknown) => error,
  );

describe("a balance", () => {
  it.each([0n, 1n, (1n << 64n) - 1n, 1n << 64n, 9_007_199_254_740_993n, I128_MAX])(
    "%s is read exactly, with its ledger",
    async (value) => {
      expect(await readerOf(client(answer(i128(value)))).readBalance(READ)).toEqual({
        balance: value,
        ledger: 500,
        rpc: "https://rpc0.example",
      });
    },
  );

  it("comes from the fallback when the primary does not answer", async () => {
    const down = client(new Error("timeout"));
    const read = await readerOf(down, client(answer(i128(7n)))).readBalance(READ);
    expect(read).toEqual({ balance: 7n, ledger: 500, rpc: "https://rpc1.example" });
    expect(down.calls).toBe(1);
  });
});

describe("a failed read is an error, never 0", () => {
  it("does not retry when the contract refuses, and keeps only the error code", async () => {
    const refusing = client({
      id: "1",
      latestLedger: 500,
      error: "HostError: Error(Storage, MissingValue)\n\nEvent log (newest first): secret-looking text",
    });
    const error = await failure(readerOf(refusing).readBalance(READ));
    expect(isChainSourceError(error, "simulation_failed") && error.details).toEqual({
      rpc: "https://rpc0.example",
      hostError: "Error(Storage, MissingValue)",
    });
    expect((error as Error).message).not.toContain("Event log");
    expect(refusing.calls).toBe(1);
  });

  it("retries when the node itself could not run the simulation", async () => {
    const broken = client({ id: "1", latestLedger: 500, error: "could not get ledger entries" });
    const error = await failure(readerOf(broken).readBalance(READ));
    expect(isChainSourceError(error, "unavailable")).toBe(true);
    expect(broken.calls).toBe(3);
  });

  it.each([
    ["nothing", null],
    ["no result", { id: "1", latestLedger: 500 }],
    ["two results", { latestLedger: 500, results: [{ xdr: "AAAA" }, { xdr: "AAAA" }] }],
    ["a result that is not XDR", { latestLedger: 500, results: [{ xdr: "not xdr" }] }],
    ["another number type", answer(nativeToScVal(5n, { type: "u64" }))],
    ["a negative balance", answer(i128(-1n))],
    ["no ledger", answer(i128(5n), null)],
    ["ledger 0", answer(i128(5n), 0)],
    ["a ledger as text", answer(i128(5n), "500")],
  ])("refuses an answer with %s", async (_name, bad) => {
    const error = await failure(readerOf(client(bad)).readBalance(READ));
    expect(isChainSourceError(error, "invalid_response")).toBe(true);
  });

  it.each([
    ["a W address as holder", { ...READ, holder: encodeMuxedContract(VAULT, 1n) }],
    ["an M address as holder", { ...READ, holder: encodeMuxedAccount(SENDER, 1n) }],
    ["text as holder", { ...READ, holder: "nobody" }],
    ["an account as token", { ...READ, tokenContractId: SENDER }],
  ])("refuses %s before asking the network", async (_name, request) => {
    const rpc = client(answer(i128(5n)));
    const error = await failure(readerOf(rpc).readBalance(request));
    expect(isDomainError(error) && error.code).toBe("validation_failed");
    expect((error as Error).message).not.toContain(request.holder);
    expect(rpc.calls).toBe(0);
  });
});

describe("FakeBalanceReader", () => {
  const transfer = (ledger: number, from: string, to: string, amount: bigint) =>
    fakeTransferEvent({ ledger, contractId: CTEST_SAC, from, to, amount });
  const chainWith = () =>
    new FakeChain({ latestLedger: 100 }).addEvents(
      transfer(90, SENDER, VAULT, 50n),
      transfer(95, VAULT, SENDER, 20n),
      transfer(101, SENDER, VAULT, 5n),
    );

  it("adds up what moved until the latest ledger", async () => {
    const chain = chainWith();
    const reader = new FakeBalanceReader(chain);
    expect(await reader.readBalance(READ)).toMatchObject({ balance: 30n, ledger: 100 });
    chain.closeLedgers();
    expect(await reader.readBalance(READ)).toMatchObject({ balance: 35n, ledger: 101 });
    chain.lagBy(8);
    expect(await reader.readBalance(READ)).toMatchObject({ balance: 50n, ledger: 93 });
  });

  it("counts an event the node hides from getEvents: how reconciliation notices a missed one", async () => {
    const chain = chainWith();
    chain.hideEvents(transfer(95, VAULT, SENDER, 20n).eventId);
    expect((await new FakeBalanceReader(chain).readBalance(READ)).balance).toBe(30n);
  });

  it("does not mix tokens, and fails and retries like the real one", async () => {
    const chain = chainWith().failNext("timeout", "http_503");
    const reader = new FakeBalanceReader(chain);
    expect((await reader.readBalance({ ...READ, tokenContractId: VAULT })).balance).toBe(0n);
    expect(chain.calls.map((c) => c.method)).toEqual(Array(3).fill("simulateTransaction"));
  });
});
