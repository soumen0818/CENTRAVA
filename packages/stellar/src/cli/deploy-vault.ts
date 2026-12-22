// `pnpm stellar:deploy-vault`: deploy the Centrava vault template with your own stellar-cli identity.
//
//   pnpm stellar:deploy-vault --network testnet --source my-admin \
//     --allow-asset native --allow-asset USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5 \
//     --operator G… --pauser G… [--admin G…|C…] [--dry-run] [--json]
//
// Options:
//   --network local|testnet       mainnet is refused until the mainnet readiness gate (P12)
//   --source <identity>           stellar-cli identity that signs and pays (never a secret key)
//   --admin <G…|C…>               vault admin; default the source identity (fine for testnet only)
//   --allow-asset <asset>         repeatable; `native` or CODE:ISSUER; its derived SAC must be deployed
//   --operator <G…|C…>            repeatable; may withdraw
//   --pauser <G…|C…>              repeatable; may pause
//   --rpc-url <url>               default: the network's default RPC
//   --wasm <path>                 default: contracts/target/wasm32v1-none/release/centrava_vault.wasm
//   --expected-sha256 <hex>       default: contracts/centrava-vault/centrava_vault.wasm.sha256
//   --dry-run                     check everything, deploy nothing
//   --json                        print the report as JSON
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { isDomainError } from "@centrava/core";
import { STELLAR_PASSPHRASES, type StellarNetwork } from "@centrava/core/env";
import { createRpcClient, NetworkCheckError, networkConfig } from "../network.js";
import { DeployError, type DeployReport, deployVault } from "../vault/deploy-vault.js";

const run = promisify(execFile);
const NETWORKS = Object.keys(STELLAR_PASSPHRASES) as StellarNetwork[];
// dist/cli/deploy-vault.js → repository root.
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
// pnpm runs package scripts in the package folder; relative paths mean the caller's folder.
const callerDir = process.env["INIT_CWD"] ?? process.cwd();

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      network: { type: "string" },
      source: { type: "string" },
      admin: { type: "string" },
      "allow-asset": { type: "string", multiple: true, default: [] },
      operator: { type: "string", multiple: true, default: [] },
      pauser: { type: "string", multiple: true, default: [] },
      "rpc-url": { type: "string" },
      wasm: { type: "string" },
      "expected-sha256": { type: "string" },
      "dry-run": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
    },
    strict: true,
    allowPositionals: false,
  });

  const network = values.network;
  if (network === undefined || !(NETWORKS as string[]).includes(network)) {
    throw new DeployError("invalid_option", `--network must be one of: ${NETWORKS.join(", ")}`);
  }
  if (values.source === undefined)
    throw new DeployError("invalid_option", "--source <stellar-cli identity> is required");

  const config = networkConfig({
    network: network as StellarNetwork,
    ...(values["rpc-url"] === undefined ? {} : { rpcUrls: [values["rpc-url"]] }),
  });
  const wasmPath =
    values.wasm === undefined
      ? resolve(repoRoot, "contracts/target/wasm32v1-none/release/centrava_vault.wasm")
      : resolve(callerDir, values.wasm);
  const expectedWasmSha256 =
    values["expected-sha256"] ??
    (await readFile(resolve(repoRoot, "contracts/centrava-vault/centrava_vault.wasm.sha256"), "utf8")).split(/\s/)[0] ??
    "";

  const json = values.json;
  const report = await deployVault(
    {
      config,
      source: values.source,
      ...(values.admin === undefined ? {} : { admin: values.admin }),
      allowAssets: values["allow-asset"],
      operators: values.operator,
      pausers: values.pauser,
      wasmPath,
      expectedWasmSha256,
      dryRun: values["dry-run"],
    },
    {
      runStellar: async (args) => {
        try {
          const { stdout } = await run("stellar", [...args], { timeout: 300_000, maxBuffer: 16 * 1024 * 1024 });
          return stdout;
        } catch (error) {
          const stderr = (error as { stderr?: string }).stderr?.trim().split("\n").slice(-3).join(" ") ?? "";
          throw new Error(stderr === "" ? (error as Error).message : stderr);
        }
      },
      readFile: async (path) => new Uint8Array(await readFile(path)),
      rpc: createRpcClient(config, config.rpcUrls[0] as string),
      log: (line) => {
        if (!json) process.stderr.write(`${line}\n`);
      },
    },
  );
  print(report, json);
  return 0;
}

function print(report: DeployReport, json: boolean): void {
  if (json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }
  const lines = [
    "",
    report.dryRun ? "Dry run: every check passed; nothing was deployed." : `Vault deployed: ${report.vault}`,
    `  network      ${report.network}`,
    `  admin        ${report.admin}`,
    `  wasm sha256  ${report.wasmSha256}`,
    ...report.allowedTokens.map((t) => `  token        ${t.asset} → ${t.contractId}`),
    ...report.operators.map((a) => `  operator     ${a}`),
    ...report.pausers.map((a) => `  pauser       ${a}`),
    ...report.warnings.map((w) => `  warning      ${w}`),
  ];
  if (report.pendingAdminCommands.length > 0) {
    lines.push(
      "",
      "The admin must now run (with the admin's own stellar-cli identity):",
      ...report.pendingAdminCommands,
    );
  }
  if (!report.dryRun) {
    lines.push(
      "",
      "Next: add this vault as a destination in Centrava. TESTNET ONLY, UNAUDITED: do not hold real value in it.",
    );
  }
  process.stdout.write(`${lines.join("\n")}\n`);
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    const known = error instanceof DeployError || error instanceof NetworkCheckError || isDomainError(error);
    process.stderr.write(`error: ${known ? (error as Error).message : String(error)}\n`);
    process.exit(known ? 1 : 2);
  },
);
