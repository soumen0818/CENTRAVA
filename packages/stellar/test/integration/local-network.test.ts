// P3-T09: the whole Stellar layer against a real local network.
//
//   deploy the vault (pnpm stellar:deploy-vault logic, real stellar-cli) → customers pay SAC
//   transfers to W addresses → RpcEventSource fetches → decodeEvent → the expected routing IDs
//
// Plus: an operator withdrawal to an M address (outbound event), and a classic multi-operation
// payment with MEMO_ID to a G destination (memo routing, and the TOID operation bits: O14).
//
// Needs the local quickstart network (`pnpm dev:infra`), stellar-cli >= 30.0.1 and the release Wasm
// (`pnpm contracts:build`). Run with `pnpm test:chain`.
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Address, Asset, Keypair, Memo, nativeToScVal, Operation, type rpc, StrKey } from "@stellar/stellar-sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contractExecutable, nativeAsset, verifySacContractId } from "../../src/assets/stellar-asset-contract.js";
import { destinationFilter } from "../../src/chain/filters.js";
import { createRpcBalanceReader } from "../../src/chain/rpc-balance-reader.js";
import { createRpcEventSource } from "../../src/chain/rpc-event-source.js";
import { decodeEvent } from "../../src/events/decode-event.js";
import type { DecodedTokenEvent } from "../../src/events/decoded-event.js";
import { createRpcClient, networkConfig, verifyNetwork } from "../../src/network.js";
import { ROUTING_ID_MAX, randomRoutingId } from "../../src/routing/routing-id.js";
import { muxedContractStrategy } from "../../src/routing/strategy.js";
import { encodeMuxedAccount } from "../../src/strkey/muxed-address.js";
import { sendTestPayment } from "../../src/testnet/test-payment.js";
import { deployVault } from "../../src/vault/deploy-vault.js";
import {
  builder,
  ensureNativeSac,
  fund,
  invoke,
  isolatedStellarCli,
  LOCAL_RPC_URL,
  submitClassic,
} from "./local-network.js";

const repoRoot = resolve(import.meta.dirname, "../../../..");
const WASM_PATH = resolve(repoRoot, "contracts/target/wasm32v1-none/release/centrava_vault.wasm");
const HASH_FILE = resolve(repoRoot, "contracts/centrava-vault/centrava_vault.wasm.sha256");

const config = networkConfig({ network: "local", rpcUrls: [LOCAL_RPC_URL] });
const server: rpc.Server = createRpcClient(config, LOCAL_RPC_URL);
const cli = await isolatedStellarCli();

const payer = Keypair.random(); // a customer paying deposits
let operator: Keypair; // the vault admin's stellar-cli identity, also granted Operator
let xlmSac = "";
let vault = "";
let startLedger = 0;

/** Fetches every event touching `destination` from `from` until caught up, and decodes it. */
async function eventsOf(destination: string, from: number): Promise<DecodedTokenEvent[]> {
  const source = createRpcEventSource(config);
  const filters = [destinationFilter(destination)];
  let page = await source.fetchEvents({ filters, limit: 200, startLedger: from });
  const raw = [...page.events];
  while (!page.caughtUp || page.events.length === 200) {
    page = await source.fetchEvents({ filters, limit: 200, cursor: page.cursor });
    raw.push(...page.events);
  }
  return raw.map((event) => {
    const result = decodeEvent(event);
    if (result.status !== "ok") throw new Error(`event ${event.eventId} did not decode: ${JSON.stringify(result)}`);
    return result.event;
  });
}

beforeAll(async () => {
  await verifyNetwork(config);
  await fund(payer.publicKey());
  xlmSac = await ensureNativeSac(server, config, payer);

  // The business's admin identity lives in stellar-cli (here in a throwaway config directory).
  await cli.runStellar([
    "keys",
    "generate",
    "itest-admin",
    "--rpc-url",
    LOCAL_RPC_URL,
    "--network-passphrase",
    config.passphrase,
    "--fund",
  ]);
  operator = Keypair.fromSecret((await cli.runStellar(["keys", "secret", "itest-admin"])).trim());
  startLedger = (await server.getLatestLedger()).sequence;

  const report = await deployVault(
    {
      config,
      source: "itest-admin",
      allowAssets: ["native"],
      operators: [operator.publicKey()],
      pausers: [payer.publicKey()],
      wasmPath: WASM_PATH,
      expectedWasmSha256: (await readFile(HASH_FILE, "utf8")).split(/\s/)[0] ?? "",
      dryRun: false,
    },
    {
      runStellar: cli.runStellar,
      readFile: async (path) => new Uint8Array(await readFile(path)),
      rpc: server,
      log: () => undefined,
    },
  );
  vault = report.vault ?? "";
}, 300_000);

afterAll(async () => {
  await cli.cleanup();
});

describe("vault deployment on the local network", () => {
  it("runs the published Wasm, allow-lists the real XLM SAC and grants the roles", async () => {
    const published = (await readFile(HASH_FILE, "utf8")).split(/\s/)[0];
    expect(await contractExecutable(server, vault)).toEqual({ kind: "wasm", wasmHash: published });
    expect(verifySacContractId(nativeAsset(), xlmSac, config.passphrase).ok).toBe(true);
  });
});

describe("deposits to W addresses, fetched and decoded", () => {
  // A random allocated ID, a small one, and the top of the allocation range.
  const routingIds = [randomRoutingId(), 1001n, ROUTING_ID_MAX];
  const amounts = [11_000_000n, 22_000_000n, 33_000_000n];
  let events: DecodedTokenEvent[] = [];

  beforeAll(async () => {
    for (const [i, routingId] of routingIds.entries()) {
      const { encodedAddress } = muxedContractStrategy.encode({ kind: "vault_contract", address: vault }, routingId);
      await invoke(server, config, payer, xlmSac, "transfer", [
        new Address(payer.publicKey()).toScVal(),
        new Address(encodedAddress).toScVal(),
        nativeToScVal(amounts[i] as bigint, { type: "i128" }),
      ]);
    }
    // A payment to the plain C… address: no routing information.
    await invoke(server, config, payer, xlmSac, "transfer", [
      new Address(payer.publicKey()).toScVal(),
      new Address(vault).toScVal(),
      nativeToScVal(44_000_000n, { type: "i128" }),
    ]);
    // The operator withdraws to the payer's M… address (an exchange-style deposit address).
    await invoke(server, config, operator, vault, "withdraw", [
      new Address(operator.publicKey()).toScVal(),
      new Address(xlmSac).toScVal(),
      new Address(encodeMuxedAccount(payer.publicKey(), 77n)).toScVal(),
      nativeToScVal(5_000_000n, { type: "i128" }),
    ]);
    events = await eventsOf(vault, startLedger);
  }, 300_000);

  it("finds every inbound payment with its exact routing ID and amount", () => {
    const inbound = events.filter((e) => e.kind === "transfer" && e.to === vault);
    expect(inbound.map((e) => [e.routing, e.amount])).toEqual([
      ...routingIds.map((id, i) => [{ kind: "u64", value: id }, amounts[i]]),
      [{ kind: "none" }, 44_000_000n],
    ]);
    for (const event of inbound) {
      expect(event.from).toBe(payer.publicKey());
      expect(event.contractId).toBe(xlmSac); // the allow-list check the processor will make
      expect(event.sep11Asset).toBe("native");
    }
  });

  it("records the operator's withdrawal as an outbound transfer with the M… ID", () => {
    const outbound = events.filter((e) => e.kind === "transfer" && e.from === vault);
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toMatchObject({
      to: payer.publicKey(),
      amount: 5_000_000n,
      routing: { kind: "u64", value: 77n },
      contractId: xlmSac,
    });
  });

  it("delivers events in chain order with unique IDs", () => {
    const ids = events.map((e) => e.eventId);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(ids);
    expect(events).toHaveLength(5);
  });

  it("matches the vault's own balance", async () => {
    const balance = await server.getSACBalance(vault, Asset.native(), config.passphrase);
    const received = events.filter((e) => e.to === vault).reduce((sum, e) => sum + e.amount, 0n);
    const sent = events.filter((e) => e.from === vault).reduce((sum, e) => sum + e.amount, 0n);
    expect(BigInt(balance.balanceEntry?.amount ?? "0")).toBe(received - sent);
  });
});

describe("balances read for reconciliation (P8-T01)", () => {
  const reader = createRpcBalanceReader(config);
  const transfer = (amount: bigint) =>
    invoke(server, config, payer, xlmSac, "transfer", [
      new Address(payer.publicKey()).toScVal(),
      new Address(vault).toScVal(),
      nativeToScVal(amount, { type: "i128" }),
    ]);

  it("equals the token contract's stored balance", async () => {
    const stored = await server.getSACBalance(vault, Asset.native(), config.passphrase);
    const read = await reader.readBalance({ tokenContractId: xlmSac, holder: vault });
    expect(read.balance).toBe(BigInt(stored.balanceEntry?.amount ?? "0"));
    expect(read.balance).toBeGreaterThan(0n);
    expect(read.ledger).toBeGreaterThanOrEqual(stored.latestLedger);
  });

  it("is 0 for a contract that never received the token, and works for an account", async () => {
    // A random one: any known contract may have been paid on a network that is used for longer.
    const unused = StrKey.encodeContract(randomBytes(32));
    expect((await reader.readBalance({ tokenContractId: xlmSac, holder: unused })).balance).toBe(0n);
    const account = Keypair.random();
    await fund(account.publicKey());
    expect((await reader.readBalance({ tokenContractId: xlmSac, holder: account.publicKey() })).balance).toBe(
      BigInt((await server.getAccountEntry(account.publicKey())).balance),
    );
  });

  it("is an error, not 0, when the token is not deployed or the account does not exist", async () => {
    const undeployed = new Asset("CTEST", Keypair.random().publicKey()).contractId(config.passphrase);
    await expect(reader.readBalance({ tokenContractId: undeployed, holder: vault })).rejects.toMatchObject({
      kind: "simulation_failed",
      details: { hostError: "Error(Storage, MissingValue)" },
    });
    await expect(
      reader.readBalance({ tokenContractId: xlmSac, holder: Keypair.random().publicKey() }),
    ).rejects.toMatchObject({ kind: "simulation_failed" });
  });

  it("belongs to exactly the ledger it names, while payments keep arriving", async () => {
    const before = await reader.readBalance({ tokenContractId: xlmSac, holder: vault });
    const reads: { balance: bigint; ledger: number }[] = [];
    let paying = true;
    const reading = (async () => {
      while (paying) reads.push(await reader.readBalance({ tokenContractId: xlmSac, holder: vault }));
    })();
    const payments: { amount: bigint; ledger: number }[] = [];
    try {
      for (let i = 0; i < 8; i++) {
        const amount = 10n ** BigInt(i); // every subset has a different sum
        payments.push({ amount, ledger: await transfer(amount) });
      }
    } finally {
      paying = false;
      await reading;
    }
    const wrong = reads.filter((read) => {
      const paid = payments.filter((p) => p.ledger <= read.ledger).reduce((sum, p) => sum + p.amount, 0n);
      return read.balance !== before.balance + paid;
    });
    expect(wrong).toEqual([]);
    // Enough reads on both sides of the payments for the check to mean something.
    expect(new Set(reads.map((read) => read.balance)).size).toBeGreaterThanOrEqual(6);
  }, 120_000);
});

describe("a test payment (P9-T04)", () => {
  it("reaches the customer's W address, from an account made for it", async () => {
    const routingId = randomRoutingId();
    const { encodedAddress } = muxedContractStrategy.encode({ kind: "vault_contract", address: vault }, routingId);
    const receipt = await sendTestPayment(config, { to: encodedAddress, amount: 10_000_000n });
    expect(receipt.ledger).not.toBeNull();
    const event = (await eventsOf(vault, receipt.ledger as number)).find((e) => e.txHash === receipt.transactionHash);
    expect(event).toMatchObject({
      from: receipt.payer,
      to: vault,
      amount: 10_000_000n,
      routing: { kind: "u64", value: routingId },
      contractId: xlmSac,
    });
  }, 60_000);

  it("is refused by the network when the payer cannot afford it", async () => {
    const { encodedAddress } = muxedContractStrategy.encode({ kind: "vault_contract", address: vault }, 1n);
    await expect(sendTestPayment(config, { to: encodedAddress, amount: 10n ** 18n })).rejects.toMatchObject({
      reason: "payment_refused",
    });
  }, 60_000);
});

describe("classic payments with MEMO_ID in a multi-operation transaction", () => {
  const destination = Keypair.random(); // a G… destination (memo strategy)
  let events: DecodedTokenEvent[] = [];
  let from = 0;

  beforeAll(async () => {
    await fund(destination.publicKey());
    from = (await server.getLatestLedger()).sequence;
    const tx = (await builder(server, config, payer))
      .addMemo(Memo.id("4242"))
      .addOperation(Operation.payment({ destination: destination.publicKey(), asset: Asset.native(), amount: "1" }))
      .addOperation(Operation.payment({ destination: destination.publicKey(), asset: Asset.native(), amount: "2" }))
      .addOperation(Operation.payment({ destination: destination.publicKey(), asset: Asset.native(), amount: "3" }))
      .build();
    await submitClassic(server, tx, payer);
    // The friendbot's funding payment can land in the same ledger: keep only the payer's payments.
    events = (await eventsOf(destination.publicKey(), from)).filter((e) => e.from === payer.publicKey());
  }, 300_000);

  it("emits one transfer per operation, each carrying the memo as a u64 routing ID", () => {
    expect(events.map((e) => [e.kind, e.to, e.amount, e.routing])).toEqual(
      [10_000_000n, 20_000_000n, 30_000_000n].map((amount) => [
        "transfer",
        destination.publicKey(),
        amount,
        { kind: "u64", value: 4242n },
      ]),
    );
  });

  it("encodes the operation index in the event ID's TOID (O14)", () => {
    expect(events.map((e) => e.operationIndex)).toEqual([0, 1, 2]);
    const toidOperationBits = events.map((e) => Number(BigInt(e.eventId.slice(0, 19)) & 0xfffn));
    // The operation part of the TOID counts from 0 and equals operationIndex (verification log V46).
    expect(toidOperationBits).toEqual([0, 1, 2]);
  });
});
