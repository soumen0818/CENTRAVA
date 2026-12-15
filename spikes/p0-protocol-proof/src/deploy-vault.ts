// P0-T05: build the contracts and deploy the vault with the ADMIN (business) identity.
// Idempotent: skips the deploy when state already has a vault that still exists on-chain.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { IDENTITIES, NETWORK, publicKeyOf, server } from "./lib/config.ts";
import { readState, saveState } from "./lib/tx.ts";

const contractsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "contracts");
const wasm = join(contractsDir, "target", "wasm32v1-none", "release", "p0_vault.wasm");

function run(args: string[], cwd?: string): { stdout: string; stderr: string } {
  const r = spawnSync("stellar", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`stellar ${args.slice(0, 3).join(" ")} failed:\n${r.stderr}`);
  return { stdout: r.stdout.trim(), stderr: r.stderr };
}

run(["contract", "build"], contractsDir);
const wasmSha256 = createHash("sha256").update(readFileSync(wasm)).digest("hex");

const existing = readState().vault;
if (typeof existing === "string") {
  try {
    await server.getContractInstance(existing);
    console.log(`vault already deployed: ${existing}`);
    process.exit(0);
  } catch {
    console.log("vault in state no longer exists on-chain (testnet reset?); redeploying");
  }
}

const admin = publicKeyOf("admin");
const { stdout, stderr } = run([
  "contract",
  "deploy",
  "--wasm",
  wasm,
  "--source-account",
  IDENTITIES.admin,
  "--network",
  NETWORK,
  "--",
  "--admin",
  admin,
]);
const vault = stdout.split("\n").at(-1) ?? "";
const vaultDeployTx = /\/tx\/([0-9a-f]{64})/.exec(stderr)?.[1];
if (!vault.startsWith("C") || !vaultDeployTx) throw new Error(`could not parse deploy output:\n${stdout}\n${stderr}`);
saveState({ vault, vaultDeployTx, vaultWasmSha256: wasmSha256 });
console.log(`vault ${vault} (deploy tx ${vaultDeployTx}, wasm sha256 ${wasmSha256})`);
