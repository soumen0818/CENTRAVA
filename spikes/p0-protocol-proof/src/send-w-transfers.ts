// P0-T06: encode W… addresses (vault + routing ID) and send SAC transfers of different amounts.
// Resumable: before sending, it reads the vault's inbound events on-chain and skips any case
// that was already delivered (same token, routing ID and amount). Nothing is sent twice.
import { webcrypto } from "node:crypto";
import {
  Address,
  encodeMuxedContractAddress,
  extractBaseAddress,
  nativeToScVal,
  Operation,
  StrKey,
} from "@stellar/stellar-sdk";
import { keypairOf, server, writeFixture } from "./lib/config.ts";
import { decodeTokenEvent, fetchEvents, vaultFilters } from "./lib/events.ts";
import { readState, saveState, stateString, submit } from "./lib/tx.ts";

const MAX_ID = (1n << 63n) - 1n; // random IDs are 63-bit (ADR-0004); test the boundary too

/** Random routing ID in [1, 2^63-1], as a decimal string (never a JS number). */
function randomRoutingId(): string {
  const buf = new BigUint64Array(1);
  let id = 0n;
  while (id === 0n) {
    webcrypto.getRandomValues(buf);
    id = (buf[0] ?? 0n) & MAX_ID;
  }
  return id.toString();
}

const vault = stateString("vault");
const ctestSac = stateString("ctestSac");
const nativeSac = stateString("nativeSac");
const sender = keypairOf("sender");

// Persist the random ID before sending, so a re-run uses the same one.
const state = readState();
const randomId = typeof state.randomRoutingId === "string" ? state.randomRoutingId : randomRoutingId();
saveState({ randomRoutingId: randomId });

interface Case {
  label: string;
  id: string;
  sac: string;
  asset: string;
  amount: bigint; // base units (7 decimals for SAC-wrapped classic assets)
}

const cases: Case[] = [
  { label: "id-1001", id: "1001", sac: ctestSac, asset: "CTEST", amount: 1_000_000_000n },
  { label: "id-1002", id: "1002", sac: ctestSac, asset: "CTEST", amount: 2_500_000_001n },
  { label: "id-random", id: randomId, sac: ctestSac, asset: "CTEST", amount: 1n },
  { label: "id-max", id: MAX_ID.toString(), sac: ctestSac, asset: "CTEST", amount: 99_999_999_999n },
  { label: "id-1001-xlm", id: "1001", sac: nativeSac, asset: "native", amount: 12_345_678n },
];

// What has already arrived at the vault since it was deployed?
const deployTx = await server.getTransaction(stateString("vaultDeployTx"));
if (deployTx.status !== "SUCCESS")
  throw new Error(`vault deploy tx status ${deployTx.status} (outside RPC retention?)`);
const deployLedger = deployTx.ledger;
const { events } = await fetchEvents(vaultFilters(vault), deployLedger);
const delivered = events.map(decodeTokenEvent).filter((d) => d.kind === "transfer" && d.to === vault);

const results = [];
for (const c of cases) {
  const w = encodeMuxedContractAddress(vault, c.id);
  if (!StrKey.isValidMuxedContract(w)) throw new Error(`invalid W for ${c.label}`);
  if (extractBaseAddress(w) !== vault) throw new Error(`base mismatch for ${c.label}`);

  const already = delivered.find(
    (d) => d.contractId === c.sac && d.toMuxedId?.type === "u64" && d.toMuxedId.value === c.id && d.amount === c.amount,
  );
  if (already) {
    console.log(`${c.label.padEnd(12)} already delivered  tx=${already.txHash} ledger=${already.ledger}`);
    results.push({ ...c, w, hash: already.txHash, ledger: already.ledger, resumed: true });
    continue;
  }

  const op = Operation.invokeContractFunction({
    contract: c.sac,
    function: "transfer",
    args: [
      new Address(sender.publicKey()).toScVal(),
      Address.fromString(w).toScVal(),
      nativeToScVal(c.amount, { type: "i128" }),
    ],
  });
  const r = await submit(sender, [op], { soroban: true });
  console.log(`${c.label.padEnd(12)} ${w}  amount=${c.amount}  tx=${r.hash} ledger=${r.ledger}`);
  results.push({ ...c, w, hash: r.hash, ledger: r.ledger, resumed: false });
}

writeFixture("p0-t06-w-transfers", { vault, transfers: results });
saveState({
  wTransfers: results.map(({ label, id, w, asset, sac, amount, hash, ledger }) => ({
    label,
    id,
    w,
    asset,
    sac,
    amount,
    hash,
    ledger,
  })),
  vaultDeployLedger: deployLedger,
});
