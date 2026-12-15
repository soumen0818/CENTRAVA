// P0-T09: (a) issuer sends to a W address → expect a `mint` event (not `transfer`);
// (b) vault withdraws to an M address → expect an outbound `transfer` from the vault;
// (c) failed transactions (classic and Soroban) → confirm NO transfer event is emitted.
// Resumable: each case is recorded in state once done.
import {
  Address,
  Asset,
  BASE_FEE,
  encodeMuxedAccount,
  encodeMuxedAccountToAddress,
  encodeMuxedContractAddress,
  nativeToScVal,
  Operation,
  type Transaction,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { keypairOf, NETWORK_PASSPHRASE, server, toJson, writeFixture } from "./lib/config.ts";
import { addrB64, decodeTokenEvent, fetchEvents, symB64, vaultFilters } from "./lib/events.ts";
import { readState, saveState, stateString, submit } from "./lib/tx.ts";

const vault = stateString("vault");
const ctestSac = stateString("ctestSac");
const issuer = keypairOf("issuer");
const admin = keypairOf("admin");
const sender = keypairOf("sender");
const ctest = new Asset("CTEST", stateString("issuer"));

type Done = Record<string, { hash: string; ledger: number; status: string }>;
const done = (readState().t09 ?? {}) as Done;
const record = (label: string, v: Done[string]) => {
  done[label] = v;
  saveState({ t09: done });
};

/** Send without throwing on on-chain failure; return final status. */
async function sendRaw(tx: Transaction): Promise<Done[string]> {
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") return { hash: sent.hash, ledger: 0, status: "REJECTED_AT_SUBMIT" };
  const r = await server.pollTransaction(sent.hash, { attempts: 30 });
  return { hash: sent.hash, ledger: "ledger" in r ? (r.ledger ?? 0) : 0, status: r.status };
}

// (a) issuer → W(vault, 2001) via SAC transfer
if (!done.issuerToW) {
  const w = encodeMuxedContractAddress(vault, "2001");
  const op = Operation.invokeContractFunction({
    contract: ctestSac,
    function: "transfer",
    args: [
      new Address(issuer.publicKey()).toScVal(),
      Address.fromString(w).toScVal(),
      nativeToScVal(7_000_000n, { type: "i128" }),
    ],
  });
  const r = await submit(issuer, [op], { soroban: true });
  record("issuerToW", { hash: r.hash, ledger: r.ledger, status: r.status });
}

// (b) admin withdraws from the vault to an M address (exchange-style deposit address)
const mSender77 = encodeMuxedAccountToAddress(encodeMuxedAccount(sender.publicKey(), "77"));
if (!done.withdrawToM) {
  const op = Operation.invokeContractFunction({
    contract: vault,
    function: "withdraw",
    args: [
      new Address(ctestSac).toScVal(),
      Address.fromString(mSender77).toScVal(),
      nativeToScVal(500_000_000n, { type: "i128" }),
    ],
  });
  const r = await submit(admin, [op], { soroban: true });
  record("withdrawToM", { hash: r.hash, ledger: r.ledger, status: r.status });
}

// (c1) classic payment that fails on-chain: pay more CTEST than the sender holds.
if (!done.failedClassic) {
  const acct = await server.getAccount(sender.publicKey());
  const tx = new TransactionBuilder(acct, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(Operation.payment({ destination: admin.publicKey(), asset: ctest, amount: "900000000.0000000" }))
    .setTimeout(60)
    .build();
  tx.sign(sender);
  record("failedClassic", await sendRaw(tx));
}

// (c2) Soroban transfer that fails on-chain: two pre-simulated txs, the 2nd spends a balance the 1st reduced.
if (!done.failedSoroban) {
  // getSACBalance only accepts contract holders (C…); a G… holder's balance is its trustline.
  const full = (await server.getTrustline(sender.publicKey(), ctest)).balance;
  const w = Address.fromString(encodeMuxedContractAddress(vault, "3001")).toScVal();
  const from = new Address(sender.publicKey()).toScVal();
  const mk = (amount: bigint) =>
    Operation.invokeContractFunction({
      contract: ctestSac,
      function: "transfer",
      args: [from, w, nativeToScVal(amount, { type: "i128" })],
    });

  const acct = await server.getAccount(sender.publicKey());
  const tx1 = await server.prepareTransaction(
    new TransactionBuilder(acct, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
      .addOperation(mk(1n))
      .setTimeout(120)
      .build(),
  );
  const tx2 = await server.prepareTransaction(
    new TransactionBuilder(acct, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
      .addOperation(mk(full))
      .setTimeout(120)
      .build(),
  );
  tx1.sign(sender);
  tx2.sign(sender);
  const r1 = await sendRaw(tx1);
  const r2 = await sendRaw(tx2);
  record("failedSorobanSetup", r1);
  record("failedSoroban", r2);
}

// Fetch events: vault (in/out), and transfers to admin G (for the failed classic payment).
const startLedger = Math.min(
  ...Object.values(done)
    .filter((d) => d.ledger > 0)
    .map((d) => d.ledger),
);
const filters = [
  ...vaultFilters(vault),
  { type: "contract" as const, topics: [[symB64("transfer"), "*", addrB64(admin.publicKey()), "**"]] },
];
const raw = await server._getEvents({ filters, startLedger, limit: 100 });
writeFixture("p0-t09-getEvents-raw", { request: { filters, startLedger, limit: 100 }, response: raw });
const decoded = (await fetchEvents(filters, startLedger)).events.map(decodeTokenEvent);
writeFixture("p0-t09-decoded", decoded);

const evFor = (label: string) => decoded.filter((d) => d.txHash === done[label]?.hash);
const failedTxDetail = async (label: string) => {
  const h = done[label]?.hash;
  if (!h) return null;
  const t = await server.getTransaction(h);
  return { status: t.status, ledger: "ledger" in t ? t.ledger : null };
};

const summary = {
  issuerToW: {
    tx: done.issuerToW,
    events: evFor("issuerToW").map((d) => ({
      kind: d.kind,
      to: d.to,
      toMuxedId: d.toMuxedId,
      amount: d.amount,
      topics: d.topicCount,
    })),
  },
  withdrawToM: {
    tx: done.withdrawToM,
    events: evFor("withdrawToM").map((d) => ({
      kind: d.kind,
      from: d.from,
      to: d.to,
      toMuxedId: d.toMuxedId,
      amount: d.amount,
    })),
  },
  failedClassic: {
    tx: done.failedClassic,
    onChain: await failedTxDetail("failedClassic"),
    tokenEvents: evFor("failedClassic").length,
  },
  failedSoroban: {
    setupTx: done.failedSorobanSetup,
    tx: done.failedSoroban,
    onChain: await failedTxDetail("failedSoroban"),
    tokenEvents: evFor("failedSoroban").length,
  },
};
const checks = {
  issuerToWIsMint:
    summary.issuerToW.events.length === 1 &&
    summary.issuerToW.events[0]?.kind === "mint" &&
    summary.issuerToW.events[0]?.toMuxedId?.type === "u64",
  withdrawIsOutboundTransfer:
    summary.withdrawToM.events.length === 1 &&
    summary.withdrawToM.events[0]?.kind === "transfer" &&
    summary.withdrawToM.events[0]?.from === vault,
  failedClassicNoEvents: done.failedClassic?.status !== "SUCCESS" && summary.failedClassic.tokenEvents === 0,
  failedSorobanNoEvents: done.failedSoroban?.status !== "SUCCESS" && summary.failedSoroban.tokenEvents === 0,
};
writeFixture("p0-t09-summary", { summary, checks });
console.log(toJson({ summary, checks }));
if (!Object.values(checks).every(Boolean)) process.exitCode = 1;
