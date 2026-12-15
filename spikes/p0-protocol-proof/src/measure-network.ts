// P0-T11: measure ledger close times over ~1,000 recent ledgers and record RPC retention.
// P0-T12: read the TTL (liveUntilLedgerSeq) of the vault instance, its Wasm code, and the vault's
// SAC balance entry, to write state-archival guidance for the vault template.
import { Asset, Contract, type rpc, xdr } from "@stellar/stellar-sdk";
import { NETWORK_PASSPHRASE, server, toJson, writeFixture } from "./lib/config.ts";
import { stateString } from "./lib/tx.ts";

// ---------- P0-T11 ----------
const health = await server.getHealth();
const SAMPLE = 1_000;
const PAGE = 200;
const startLedger = health.latestLedger - SAMPLE - 5;
const ledgers: rpc.Api.LedgerResponse[] = [];
let page = await server.getLedgers({ startLedger, pagination: { limit: PAGE } });
ledgers.push(...page.ledgers);
while (ledgers.length < SAMPLE && page.ledgers.length > 0) {
  page = await server.getLedgers({ pagination: { cursor: page.cursor, limit: PAGE } });
  ledgers.push(...page.ledgers);
}
ledgers.length = Math.min(ledgers.length, SAMPLE);

const extTypes = new Map<string, number>();
const closeMs = ledgers.map((l) => {
  const sv = l.headerXdr.header.scpValue;
  extTypes.set(sv.ext.type, (extTypes.get(sv.ext.type) ?? 0) + 1);
  if (sv.ext.type === "stellarValueSignedMs") return sv.ext.signedMsValue.closeTimeMs;
  if (sv.ext.type === "stellarValueEmptyTxSetMs") return sv.ext.proposedMsValue.closeTimeMs;
  return sv.closeTime * 1000n; // seconds-only header
});
const deltas = closeMs
  .slice(1)
  .map((t, i) => Number(t - (closeMs[i] ?? t)))
  .sort((a, b) => a - b);
const pct = (p: number) => deltas[Math.min(deltas.length - 1, Math.floor((p / 100) * deltas.length))] ?? 0;
const meanMs = deltas.reduce((a, b) => a + b, 0) / deltas.length;
const t11 = {
  sampledLedgers: ledgers.length,
  range: [ledgers[0]?.sequence, ledgers.at(-1)?.sequence],
  headerExtTypes: Object.fromEntries(extTypes),
  closeIntervalMs: {
    mean: Math.round(meanMs),
    p50: pct(50),
    p95: pct(95),
    p99: pct(99),
    min: deltas[0],
    max: deltas.at(-1),
  },
  rpcHealth: health,
  retentionDaysAtMean: Number(((health.ledgerRetentionWindow * meanMs) / 86_400_000).toFixed(2)),
  rpcGetLedgersRetention: { oldest: page.oldestLedger, latest: page.latestLedger },
};

// ---------- P0-T12 ----------
const vault = stateString("vault");
const ctest = new Asset("CTEST", stateString("issuer"));
const latest = (await server.getLatestLedger()).sequence;
const days = (ledgersLeft: number) => Number(((ledgersLeft * meanMs) / 86_400_000).toFixed(1));
const ttlOf = (live: number | undefined) =>
  live === undefined ? null : { liveUntilLedgerSeq: live, ledgersLeft: live - latest, daysLeft: days(live - latest) };

const instanceKey = new Contract(vault).getFootprint();
const [instanceEntry] = (await server.getLedgerEntries(instanceKey)).entries;
let wasmTtl = null;
const instance = await server.getContractInstance(vault);
if (instance.executable.type === "contractExecutableWasm") {
  const codeKey = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: instance.executable.wasmHash }));
  const [codeEntry] = (await server.getLedgerEntries(codeKey)).entries;
  wasmTtl = ttlOf(codeEntry?.liveUntilLedgerSeq);
}
const vaultBalance = await server.getSACBalance(vault, ctest, NETWORK_PASSPHRASE);
const ctestSacInstance = (
  await server.getLedgerEntries(new Contract(ctest.contractId(NETWORK_PASSPHRASE)).getFootprint())
).entries[0];

const t12 = {
  latestLedger: latest,
  vaultInstance: ttlOf(instanceEntry?.liveUntilLedgerSeq),
  vaultWasmCode: wasmTtl,
  vaultCtestBalanceEntry: {
    amount: vaultBalance.balanceEntry?.amount,
    ...ttlOf(vaultBalance.balanceEntry?.liveUntilLedgerSeq),
  },
  ctestSacInstance: ttlOf(ctestSacInstance?.liveUntilLedgerSeq),
  note: "Vault constructor/withdraw extend instance TTL to 518,400 ledgers when < 120,960 remain.",
};

writeFixture("p0-t11-t12-network", { t11, t12 });
console.log(toJson({ t11, t12 }));
