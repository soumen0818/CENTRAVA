// P0-T10: fake-token attack. An attacker contract emits an event that looks exactly like a SAC
// transfer to our vault (same topics, forged SEP-11 asset string, to_muxed_id). Our filter (topics
// only, no contractIds) WILL return it. The defence: only events emitted by an allow-listed SAC ID
// that we DERIVED ourselves from (asset code, issuer, network) may create deposits.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Address, Asset, nativeToScVal, Operation } from "@stellar/stellar-sdk";
import { IDENTITIES, keypairOf, NETWORK, NETWORK_PASSPHRASE, stellarCli, toJson, writeFixture } from "./lib/config.ts";
import { type DecodedTokenEvent, decodeTokenEvent, fetchEvents, vaultFilters } from "./lib/events.ts";
import { readState, saveState, stateString, submit } from "./lib/tx.ts";

const vault = stateString("vault");
const issuer = stateString("issuer");
const attacker = keypairOf("attacker");
const wasm = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "contracts",
  "target",
  "wasm32v1-none",
  "release",
  "p0_fake_token.wasm",
);

// 1) Deploy the attacker's contract (once).
let fakeToken = readState().fakeToken as string | undefined;
if (!fakeToken) {
  fakeToken = stellarCli([
    "contract",
    "deploy",
    "--wasm",
    wasm,
    "--source-account",
    IDENTITIES.attacker,
    "--network",
    NETWORK,
  ]);
  saveState({ fakeToken });
}

// 2) Emit the forged "transfer" (once): 1,000,000,000 "CTEST" to routing ID 1001. No tokens move.
let fakeTx = readState().fakeTx as { hash: string; ledger: number } | undefined;
if (!fakeTx) {
  const op = Operation.invokeContractFunction({
    contract: fakeToken,
    function: "fake_transfer",
    args: [
      new Address(attacker.publicKey()).toScVal(),
      new Address(vault).toScVal(),
      nativeToScVal(`CTEST:${issuer}`, { type: "string" }),
      nativeToScVal(1001n, { type: "u64" }),
      nativeToScVal(10_000_000_000_000_000n, { type: "i128" }),
    ],
  });
  const r = await submit(attacker, [op], { soroban: true });
  fakeTx = { hash: r.hash, ledger: r.ledger };
  saveState({ fakeTx });
}

// 3) Fetch everything touching the vault and apply the allow-list rule.
const { events } = await fetchEvents(vaultFilters(vault), readState().vaultDeployLedger as number);
const decoded = events.map(decodeTokenEvent);

// Allow-list: SAC IDs derived locally from the configured assets (never taken from the event).
const allowList = new Map<string, string>([
  [new Asset("CTEST", issuer).contractId(NETWORK_PASSPHRASE), `CTEST:${issuer}`],
  [Asset.native().contractId(NETWORK_PASSPHRASE), "native"],
]);
const classify = (d: DecodedTokenEvent) =>
  allowList.has(d.contractId) ? "ACCEPT (allow-listed SAC)" : "REJECT (emitter not an allow-listed SAC)";

const forged = decoded.find((d) => d.txHash === fakeTx.hash);
const summary = {
  fakeToken,
  forgedEvent: forged ?? null,
  forgedLooksLikeRealTransfer:
    forged !== undefined &&
    forged.kind === "transfer" &&
    forged.to === vault &&
    forged.sep11Asset === `CTEST:${issuer}` &&
    forged.toMuxedId?.type === "u64",
  forgedReturnedByOurFilter: forged !== undefined,
  forgedDecision: forged ? classify(forged) : null,
  decisions: decoded.map((d) => ({
    tx: d.txHash.slice(0, 10),
    kind: d.kind,
    emitter: d.contractId,
    sep11: d.sep11Asset,
    decision: classify(d),
  })),
};
writeFixture("p0-t10-fake-token", summary);
console.log(toJson(summary));
const ok =
  summary.forgedReturnedByOurFilter &&
  summary.forgedDecision?.startsWith("REJECT") === true &&
  decoded.filter((d) => d.txHash !== fakeTx.hash).every((d) => classify(d).startsWith("ACCEPT"));
console.log(`\nP0-T10 ${ok ? "PASS" : "FAIL"}: forged event rejected; all real SAC events accepted.`);
if (!ok) process.exitCode = 1;
