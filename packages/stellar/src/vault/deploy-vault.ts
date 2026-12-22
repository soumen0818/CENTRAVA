// Deploying the Centrava vault template (P3-T08, vault-contract.md §6).
//
// Runs on the business's machine with the business's own stellar-cli identity: Centrava never
// holds a key that controls a vault (ADR-0003). Every step that could deploy the wrong thing is
// checked before or after it happens:
//
//   before  stellar-cli version, RPC network and protocol, the Wasm file's SHA-256 against the
//           published hash, every asset's derived SAC ID and that it is deployed
//   after   the contract on chain runs exactly that Wasm (hash read from the ledger), and its
//           admin is the one asked for
//
// Then, when the deploying identity is the admin, the allow-list and roles are set; otherwise the
// script prints the commands the admin has to run. Mainnet is refused until the mainnet readiness
// gate (plan P12).
import { createHash } from "node:crypto";
import { StrKey } from "@stellar/stellar-sdk";
import {
  contractExecutable,
  deriveSacContractId,
  isNativeLookalike,
  type LedgerEntriesClient,
  parseSep11Asset,
  sep11String,
} from "../assets/stellar-asset-contract.js";
import { type NetworkConfig, type NetworkInfoClient, verifyNetwork } from "../network.js";
import { addressKind } from "../strkey/muxed-address.js";

export const MIN_STELLAR_CLI_VERSION = [30, 0, 1] as const;

export type DeployFailure =
  | "mainnet_disabled"
  | "invalid_option"
  | "secret_key_given"
  | "stellar_cli_too_old"
  | "wasm_mismatch"
  | "native_lookalike"
  | "sac_not_deployed"
  | "deploy_failed"
  | "deployed_code_mismatch"
  | "admin_mismatch"
  | "configure_failed";

export class DeployError extends Error {
  override readonly name = "DeployError";
  readonly reason: DeployFailure;

  constructor(reason: DeployFailure, message: string) {
    super(message);
    this.reason = reason;
  }
}

export interface DeployVaultOptions {
  readonly config: NetworkConfig;
  /** The stellar-cli identity that pays for and signs the deployment (never a secret key). */
  readonly source: string;
  /** Vault admin (G… or C…). Default: the source identity's address. */
  readonly admin?: string;
  /** SEP-11 assets to allow-list: `native` or `CODE:ISSUER`. */
  readonly allowAssets: readonly string[];
  readonly operators: readonly string[];
  readonly pausers: readonly string[];
  readonly wasmPath: string;
  /** Lowercase hex SHA-256 the Wasm must have (the published release hash). */
  readonly expectedWasmSha256: string;
  /** Check everything and print the plan, but deploy nothing. */
  readonly dryRun: boolean;
}

export interface DeployVaultDeps {
  /** Runs `stellar <args>` without a shell and returns stdout; throws with stderr on failure. */
  readonly runStellar: (args: readonly string[]) => Promise<string>;
  readonly readFile: (path: string) => Promise<Uint8Array>;
  readonly rpc: LedgerEntriesClient & NetworkInfoClient;
  readonly log: (line: string) => void;
}

export interface AllowedToken {
  readonly asset: string;
  readonly contractId: string;
}

export interface DeployReport {
  readonly network: string;
  readonly dryRun: boolean;
  /** The vault's C… address; null in a dry run. */
  readonly vault: string | null;
  readonly wasmSha256: string;
  readonly admin: string;
  readonly allowedTokens: readonly AllowedToken[];
  readonly operators: readonly string[];
  readonly pausers: readonly string[];
  /** Commands the admin still has to run (when the source identity is not the admin). */
  readonly pendingAdminCommands: readonly string[];
  readonly warnings: readonly string[];
}

const IDENTITY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

function checkVersion(output: string): void {
  const match = /stellar (\d+)\.(\d+)\.(\d+)/.exec(output);
  const found = match === null ? null : [Number(match[1]), Number(match[2]), Number(match[3])];
  // Compare major, then minor, then patch.
  const order =
    found === null ? -1 : (found.map((n, i) => n - (MIN_STELLAR_CLI_VERSION[i] ?? 0)).find((d) => d !== 0) ?? 0);
  if (order < 0) {
    throw new DeployError(
      "stellar_cli_too_old",
      `stellar-cli ${MIN_STELLAR_CLI_VERSION.join(".")} or newer is required`,
    );
  }
}

function checkIdentity(source: string): void {
  // stellar-cli also accepts a secret key in --source-account. Refuse it: it would end up in the
  // shell history and the process list.
  if (StrKey.isValidEd25519SecretSeed(source)) {
    throw new DeployError("secret_key_given", "--source must name a stellar-cli identity, never a secret key");
  }
  if (!IDENTITY_PATTERN.test(source)) {
    throw new DeployError("invalid_option", "--source must be a stellar-cli identity name (letters, digits, _ . -)");
  }
}

function checkHolder(address: string, what: string): void {
  const kind = addressKind(address);
  if (kind !== "account" && kind !== "contract") {
    throw new DeployError("invalid_option", `${what} must be an account (G…) or contract (C…) address`);
  }
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** The network flags every stellar-cli call gets, so the CLI's own config cannot point elsewhere. */
function networkArgs(config: NetworkConfig): string[] {
  const rpcUrl = config.rpcUrls[0] as string;
  return ["--rpc-url", rpcUrl, "--network-passphrase", config.passphrase];
}

function shellQuote(arg: string): string {
  return /^[A-Za-z0-9_./:@=-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

/** Last non-empty line of a stellar-cli output, without the quotes a JSON string carries. */
function lastValue(output: string): string {
  const lines = output.trim().split("\n");
  return (lines[lines.length - 1] ?? "").trim().replace(/^"|"$/g, "");
}

export async function deployVault(options: DeployVaultOptions, deps: DeployVaultDeps): Promise<DeployReport> {
  const { config } = options;
  const warnings: string[] = [];
  if (config.network === "mainnet") {
    throw new DeployError("mainnet_disabled", "mainnet is disabled until the mainnet readiness gate (plan P12)");
  }
  checkIdentity(options.source);
  if (!SHA256_PATTERN.test(options.expectedWasmSha256)) {
    throw new DeployError("invalid_option", "the expected Wasm hash must be 64 lowercase hex characters");
  }
  for (const address of [...options.operators, ...options.pausers]) checkHolder(address, "every operator and pauser");

  // 1. Tools and network.
  checkVersion(await deps.runStellar(["--version"]));
  await verifyNetwork(config, () => deps.rpc);
  deps.log(`network: ${config.id} (RPC checked: passphrase and protocol)`);

  // 2. The exact Wasm that was published.
  const wasmSha256 = sha256Hex(await deps.readFile(options.wasmPath));
  if (wasmSha256 !== options.expectedWasmSha256) {
    throw new DeployError(
      "wasm_mismatch",
      `the Wasm file's SHA-256 is ${wasmSha256}, not the published ${options.expectedWasmSha256}: refusing to deploy it`,
    );
  }
  deps.log(`wasm: ${options.wasmPath} (SHA-256 ${wasmSha256}, matches the published hash)`);

  // 3. Who signs, who administers.
  const sourceAddress = lastValue(await deps.runStellar(["keys", "address", options.source]));
  if (addressKind(sourceAddress) !== "account") {
    throw new DeployError("invalid_option", `stellar-cli identity "${options.source}" has no account address`);
  }
  const admin = options.admin ?? sourceAddress;
  checkHolder(admin, "--admin");
  if (admin === sourceAddress) {
    warnings.push(
      "the admin is a single key: fine for testnet; for real value use a multisig account or smart account (see the vault README)",
    );
  }

  // 4. Assets: only the real Stellar Asset Contract of each asset on this network.
  const allowedTokens: AllowedToken[] = [];
  for (const text of options.allowAssets) {
    const asset = parseSep11Asset(text);
    if (isNativeLookalike(asset)) {
      throw new DeployError("native_lookalike", `"${text}" is a token named XLM that is not native XLM: refusing it`);
    }
    const contractId = deriveSacContractId(asset, config.passphrase);
    const onChain = await contractExecutable(deps.rpc, contractId);
    if (onChain.kind !== "stellar_asset") {
      throw new DeployError(
        "sac_not_deployed",
        `the Stellar Asset Contract of ${sep11String(asset)} (${contractId}) is not deployed on ${config.id}; ` +
          `deploy it first: stellar contract asset deploy --asset ${sep11String(asset)}`,
      );
    }
    allowedTokens.push({ asset: sep11String(asset), contractId });
  }

  const configureSteps: string[][] = [
    ...allowedTokens.map((t) => ["set_token_allowed", "--token", t.contractId, "--allowed", "true"]),
    ...options.operators.map((a) => ["grant_role", "--role", "Operator", "--account", a]),
    ...options.pausers.map((a) => ["grant_role", "--role", "Pauser", "--account", a]),
  ];
  const report = {
    network: config.id,
    wasmSha256,
    admin,
    allowedTokens,
    operators: [...options.operators],
    pausers: [...options.pausers],
    warnings,
  };
  if (options.dryRun) {
    return { ...report, dryRun: true, vault: null, pendingAdminCommands: [] };
  }

  // 5. Deploy.
  let vault: string;
  try {
    const output = await deps.runStellar([
      "contract",
      "deploy",
      "--wasm",
      options.wasmPath,
      "--source-account",
      options.source,
      ...networkArgs(config),
      "--",
      "--admin",
      admin,
    ]);
    vault = lastValue(output);
  } catch (error) {
    throw new DeployError("deploy_failed", `stellar contract deploy failed: ${(error as Error).message}`);
  }
  if (addressKind(vault) !== "contract") {
    throw new DeployError("deploy_failed", "stellar contract deploy did not print a contract address");
  }
  deps.log(`deployed: ${vault}`);

  // 6. Check what is on chain, not what we think we sent.
  const deployed = await contractExecutable(deps.rpc, vault);
  if (deployed.kind !== "wasm" || deployed.wasmHash !== wasmSha256) {
    throw new DeployError(
      "deployed_code_mismatch",
      `the contract at ${vault} does not run the published Wasm (found ${deployed.kind} ${deployed.wasmHash ?? ""})`,
    );
  }
  const invoke = (args: readonly string[]) =>
    deps.runStellar([
      "contract",
      "invoke",
      "--id",
      vault,
      "--source-account",
      options.source,
      ...networkArgs(config),
      "--",
      ...args,
    ]);
  const onChainAdmin = lastValue(await invoke(["admin"]));
  if (onChainAdmin !== admin) {
    throw new DeployError("admin_mismatch", `the vault's admin is ${onChainAdmin}, not ${admin}`);
  }
  deps.log("verified on chain: code hash and admin");

  // 7. Configure, or hand the admin the commands.
  const pendingAdminCommands: string[] = [];
  if (admin === sourceAddress) {
    for (const step of configureSteps) {
      try {
        await invoke(step);
      } catch (error) {
        throw new DeployError("configure_failed", `${step[0]} failed: ${(error as Error).message}`);
      }
      deps.log(`done: ${step.join(" ")}`);
    }
  } else {
    const rpcUrl = config.rpcUrls[0] as string;
    for (const step of configureSteps) {
      pendingAdminCommands.push(
        [
          "stellar",
          "contract",
          "invoke",
          "--id",
          vault,
          "--source-account",
          "<admin-identity>",
          "--rpc-url",
          rpcUrl,
          "--network-passphrase",
          config.passphrase,
          "--",
          ...step,
        ]
          .map(shellQuote)
          .join(" "),
      );
    }
  }
  return { ...report, dryRun: false, vault, pendingAdminCommands };
}
