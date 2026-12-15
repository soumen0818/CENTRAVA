// P0-T04: issue CTEST, deploy its Stellar Asset Contract (SAC), and check that SAC IDs derived
// with the SDK equal the IDs that exist on-chain (for CTEST and native XLM).
import { mkdirSync } from "node:fs";
import { Asset, Operation } from "@stellar/stellar-sdk";
import {
  FIXTURES_DIR,
  IDENTITIES,
  keypairOf,
  NETWORK,
  NETWORK_PASSPHRASE,
  publicKeyOf,
  server,
  stellarCli,
  writeFixture,
} from "./lib/config.ts";
import { saveState, submit } from "./lib/tx.ts";

mkdirSync(FIXTURES_DIR, { recursive: true });

const issuer = publicKeyOf("issuer");
const ctest = new Asset("CTEST", issuer);
const sender = keypairOf("sender");

// 1) Sender trusts CTEST, issuer pays sender 1,000,000 CTEST (classic payment from issuer = mint).
let trustlineExists = true;
let senderBalance = 0n;
try {
  senderBalance = (await server.getTrustline(sender.publicKey(), ctest)).balance;
} catch {
  trustlineExists = false;
}
if (!trustlineExists) {
  const trust = await submit(sender, [Operation.changeTrust({ asset: ctest })]);
  console.log(`changeTrust  ${trust.hash} (ledger ${trust.ledger})`);
}
// Re-runnable: only issue when the sender is low (< 100,000 CTEST = 1e12 base units).
let mintHash: string | null = null;
if (senderBalance < 1_000_000_000_000n) {
  const mint = await submit(keypairOf("issuer"), [
    Operation.payment({ destination: sender.publicKey(), asset: ctest, amount: "1000000.0000000" }),
  ]);
  mintHash = mint.hash;
  console.log(`issue CTEST  ${mint.hash} (ledger ${mint.ledger})`);
} else {
  console.log(`sender already holds ${senderBalance} CTEST base units; not issuing more`);
}

// 2) Derive SAC IDs with the SDK (no network call).
const derivedCtest = ctest.contractId(NETWORK_PASSPHRASE);
const derivedNative = Asset.native().contractId(NETWORK_PASSPHRASE);

// 3) Deploy the CTEST SAC via stellar-cli (idempotent: an existing SAC is fine).
let deployedCtest: string;
try {
  deployedCtest = stellarCli([
    "contract",
    "asset",
    "deploy",
    "--asset",
    `CTEST:${issuer}`,
    "--source-account",
    IDENTITIES.issuer,
    "--network",
    NETWORK,
  ]);
} catch (err) {
  const msg = String((err as { stderr?: unknown }).stderr ?? err);
  if (!/exist/i.test(msg)) throw err;
  deployedCtest = derivedCtest; // already deployed; verified on-chain below
  console.log("CTEST SAC already deployed");
}

// 4) Verify both contracts exist on-chain and are SACs, at the derived IDs.
async function onChainExecutable(contractId: string): Promise<string> {
  const instance = await server.getContractInstance(contractId);
  return instance.executable.type;
}
const ctestExec = await onChainExecutable(derivedCtest);
const nativeExec = await onChainExecutable(derivedNative);

const result = {
  network: NETWORK,
  ctest: { asset: `CTEST:${issuer}`, derived: derivedCtest, deployed: deployedCtest, executable: ctestExec },
  native: { asset: "native", derived: derivedNative, executable: nativeExec },
  match: derivedCtest === deployedCtest,
  txs: { mint: mintHash },
};
writeFixture("p0-t04-sac-ids", result);
saveState({ issuer, ctestSac: derivedCtest, nativeSac: derivedNative });
console.log(toPretty(result));
if (!result.match) process.exitCode = 1;

function toPretty(v: unknown): string {
  return JSON.stringify(v, null, 2);
}
