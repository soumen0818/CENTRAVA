import { createHash } from "node:crypto";
import { STELLAR_PASSPHRASES } from "@centrava/core/env";
import { Address, Contract, Keypair, type rpc, StrKey, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { networkConfig } from "../network.js";
import { DeployError, type DeployVaultOptions, deployVault } from "./deploy-vault.js";

const WASM = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
const WASM_SHA256 = createHash("sha256").update(WASM).digest("hex");
const SOURCE = Keypair.random().publicKey();
const OPERATOR = Keypair.random().publicKey();
const PAUSER = Keypair.random().publicKey();
const MULTISIG_ADMIN = StrKey.encodeContract(new Uint8Array(32).fill(9));
const VAULT = StrKey.encodeContract(new Uint8Array(32).fill(4));
const LOCAL_XLM_SAC = "CDMLFMKMMD7MWZP3FKUBZPVHTUEDLSX4BYGYKH4GCESXYHS3IHQ4EIG4";
const CTEST = "CTEST:GBNCHI5I3KPO2KRTO4LSN4DSZK2DZHA6L5ZCCSHOT4CBEBOWIAUZFVVF";

type Executable = xdr.ContractExecutable;

/** A fake chain + stellar-cli: the vault only exists on the chain after `contract deploy` ran. */
function fakeWorld(overrides: { deployedWasm?: Uint8Array; adminReply?: string; cliVersion?: string } = {}) {
  const contracts = new Map<string, Executable>([
    [LOCAL_XLM_SAC, xdr.ContractExecutable.contractExecutableStellarAsset()],
  ]);
  const calls: string[][] = [];
  let deployedAdmin = "";
  const instance = (contractId: string, executable: Executable): rpc.Api.LedgerEntryResult => ({
    key: new Contract(contractId).getFootprint(),
    val: xdr.LedgerEntryData.contractData(
      new xdr.ContractDataEntry({
        ext: xdr.ExtensionPoint.v0(),
        contract: new Address(contractId).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent,
        val: xdr.ScVal.scvContractInstance(new xdr.ScContractInstance({ executable, storage: null })),
      }),
    ),
  });
  const rpcClient = {
    async getNetwork(): Promise<{ passphrase: string; protocolVersion: number }> {
      return { passphrase: STELLAR_PASSPHRASES.local, protocolVersion: 30 };
    },
    async getLedgerEntries(...keys: xdr.LedgerKey[]): Promise<rpc.Api.GetLedgerEntriesResponse> {
      const key = keys[0] as unknown as { contractData: { contract: xdr.ScAddress } };
      const contractId = Address.fromScAddress(key.contractData.contract).toString();
      const executable = contracts.get(contractId);
      return { entries: executable === undefined ? [] : [instance(contractId, executable)], latestLedger: 100 };
    },
  };
  const runStellar = async (args: readonly string[]): Promise<string> => {
    calls.push([...args]);
    if (args[0] === "--version") return `${overrides.cliVersion ?? "stellar 30.0.1 (f2a7b74)"}\n`;
    if (args[0] === "keys") return `${SOURCE}\n`;
    if (args[1] === "deploy") {
      const hash = createHash("sha256")
        .update(overrides.deployedWasm ?? WASM)
        .digest();
      contracts.set(VAULT, xdr.ContractExecutable.contractExecutableWasm(new Uint8Array(hash)));
      deployedAdmin = args[args.indexOf("--admin") + 1] ?? "";
      return `ℹ️ Deploying…\n${VAULT}\n`;
    }
    if (args[1] === "invoke" && args[args.length - 1] === "admin")
      return `"${overrides.adminReply ?? deployedAdmin}"\n`;
    return "";
  };
  return { calls, rpc: rpcClient, runStellar, contracts };
}

/** The DeployError a call was refused with (fails the test if it succeeded). */
async function refusalOf(promise: Promise<unknown>): Promise<DeployError> {
  return promise.then(
    () => {
      throw new Error("expected a refusal");
    },
    (error: unknown) => error as DeployError,
  );
}

function options(extra: Partial<DeployVaultOptions> = {}): DeployVaultOptions {
  return {
    config: networkConfig({ network: "local" }),
    source: "centrava-local-dev",
    allowAssets: ["native"],
    operators: [OPERATOR],
    pausers: [PAUSER],
    wasmPath: "/repo/contracts/target/centrava_vault.wasm",
    expectedWasmSha256: WASM_SHA256,
    dryRun: false,
    ...extra,
  };
}

function deps(world: ReturnType<typeof fakeWorld>, wasm: Uint8Array = WASM) {
  return { runStellar: world.runStellar, rpc: world.rpc, readFile: async () => wasm, log: () => undefined };
}

const deployCalls = (world: ReturnType<typeof fakeWorld>) => world.calls.filter((c) => c[1] === "deploy");
const invokeCalls = (world: ReturnType<typeof fakeWorld>) =>
  world.calls.filter((c) => c[1] === "invoke").map((c) => c.slice(c.indexOf("--") + 1));

async function expectRefusal(promise: Promise<unknown>, reason: string, world: ReturnType<typeof fakeWorld>) {
  await expect(promise).rejects.toMatchObject({ reason });
  expect(deployCalls(world)).toEqual([]); // refused before anything was deployed
}

describe("deployVault: happy path", () => {
  it("deploys, verifies the code and admin on chain, then allow-lists and grants roles", async () => {
    const world = fakeWorld();
    const report = await deployVault(options(), deps(world));
    expect(report).toMatchObject({
      network: "stellar:local",
      dryRun: false,
      vault: VAULT,
      wasmSha256: WASM_SHA256,
      admin: SOURCE,
      allowedTokens: [{ asset: "native", contractId: LOCAL_XLM_SAC }],
      operators: [OPERATOR],
      pausers: [PAUSER],
      pendingAdminCommands: [],
    });
    expect(report.warnings.join(" ")).toMatch(/single key/);
    const deploy = deployCalls(world)[0] ?? [];
    expect(deploy).toEqual([
      "contract",
      "deploy",
      "--wasm",
      "/repo/contracts/target/centrava_vault.wasm",
      "--source-account",
      "centrava-local-dev",
      "--rpc-url",
      "http://localhost:8000/rpc",
      "--network-passphrase",
      STELLAR_PASSPHRASES.local,
      "--",
      "--admin",
      SOURCE,
    ]);
    expect(invokeCalls(world)).toEqual([
      ["admin"],
      ["set_token_allowed", "--token", LOCAL_XLM_SAC, "--allowed", "true"],
      ["grant_role", "--role", "Operator", "--account", OPERATOR],
      ["grant_role", "--role", "Pauser", "--account", PAUSER],
    ]);
  });

  it("with a separate (multisig) admin: deploys, then hands the admin the commands", async () => {
    const world = fakeWorld();
    const report = await deployVault(options({ admin: MULTISIG_ADMIN }), deps(world));
    expect(report.admin).toBe(MULTISIG_ADMIN);
    expect(report.warnings).toEqual([]);
    expect(invokeCalls(world)).toEqual([["admin"]]); // nothing the admin must sign
    expect(report.pendingAdminCommands).toHaveLength(3);
    expect(report.pendingAdminCommands[0]).toContain(`--id ${VAULT}`);
    expect(report.pendingAdminCommands[0]).toContain("set_token_allowed --token");
    // The passphrase has spaces and a semicolon: it must be quoted for the shell.
    expect(report.pendingAdminCommands[0]).toContain(`'${STELLAR_PASSPHRASES.local}'`);
  });

  it("dry run: every check runs, nothing is deployed", async () => {
    const world = fakeWorld();
    const report = await deployVault(options({ dryRun: true }), deps(world));
    expect(report).toMatchObject({ dryRun: true, vault: null, allowedTokens: [{ contractId: LOCAL_XLM_SAC }] });
    expect(deployCalls(world)).toEqual([]);
    expect(invokeCalls(world)).toEqual([]);
  });

  it("accepts newer stellar-cli versions", async () => {
    for (const version of ["stellar 30.0.1", "stellar 30.1.0", "stellar 31.0.0 (abc)"]) {
      await expect(
        deployVault(options({ dryRun: true }), deps(fakeWorld({ cliVersion: version }))),
      ).resolves.toBeDefined();
    }
  });
});

describe("deployVault: refused before deploying", () => {
  it("mainnet", async () => {
    const world = fakeWorld();
    const config = {
      ...networkConfig({ network: "testnet" }),
      network: "mainnet" as const,
      id: "stellar:mainnet" as const,
    };
    await expectRefusal(deployVault(options({ config }), deps(world)), "mainnet_disabled", world);
  });

  it("a secret key or a malformed identity as --source", async () => {
    const world = fakeWorld();
    const secret = Keypair.random().secret();
    const error = await refusalOf(deployVault(options({ source: secret }), deps(world)));
    expect(error).toMatchObject({ reason: "secret_key_given" });
    expect(error.message).not.toContain(secret);
    await expectRefusal(deployVault(options({ source: "my key; rm -rf /" }), deps(world)), "invalid_option", world);
    expect(world.calls).toEqual([]);
  });

  it("a Wasm file that is not the published build", async () => {
    const world = fakeWorld();
    await expectRefusal(deployVault(options(), deps(world, new Uint8Array([1, 2, 3]))), "wasm_mismatch", world);
    await expectRefusal(deployVault(options({ expectedWasmSha256: "abc" }), deps(world)), "invalid_option", world);
  });

  it("an old or unknown stellar-cli", async () => {
    for (const version of ["stellar 30.0.0", "stellar 29.9.9", "command not found"]) {
      const world = fakeWorld({ cliVersion: version });
      await expectRefusal(deployVault(options(), deps(world)), "stellar_cli_too_old", world);
    }
  });

  it("an RPC on another network", async () => {
    const world = fakeWorld();
    world.rpc.getNetwork = async () => ({ passphrase: STELLAR_PASSPHRASES.testnet, protocolVersion: 30 });
    await expect(deployVault(options(), deps(world))).rejects.toMatchObject({ reason: "passphrase_mismatch" });
    expect(deployCalls(world)).toEqual([]);
  });

  it("an XLM lookalike, or an asset whose SAC is not deployed", async () => {
    const world = fakeWorld();
    const lookalike = "XLM:GBNCHI5I3KPO2KRTO4LSN4DSZK2DZHA6L5ZCCSHOT4CBEBOWIAUZFVVF";
    await expectRefusal(deployVault(options({ allowAssets: [lookalike] }), deps(world)), "native_lookalike", world);
    const error = await refusalOf(deployVault(options({ allowAssets: [CTEST] }), deps(world)));
    expect(error).toMatchObject({ reason: "sac_not_deployed" });
    expect(error.message).toContain("stellar contract asset deploy --asset CTEST:");
    expect(deployCalls(world)).toEqual([]);
  });

  it("muxed or malformed admin, operator or pauser addresses", async () => {
    const world = fakeWorld();
    const muxed = "MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAAAAAAAACJUQ";
    await expectRefusal(deployVault(options({ operators: [muxed] }), deps(world)), "invalid_option", world);
    await expectRefusal(deployVault(options({ pausers: ["nope"] }), deps(world)), "invalid_option", world);
    await expectRefusal(deployVault(options({ admin: muxed }), deps(world)), "invalid_option", world);
  });
});

describe("deployVault: checks after deploying", () => {
  it("the contract on chain runs other code", async () => {
    const world = fakeWorld({ deployedWasm: new Uint8Array([9, 9, 9]) });
    await expect(deployVault(options(), deps(world))).rejects.toMatchObject({ reason: "deployed_code_mismatch" });
    expect(invokeCalls(world)).toEqual([]); // nothing configured on the wrong contract
  });

  it("the vault reports another admin", async () => {
    const world = fakeWorld({ adminReply: Keypair.random().publicKey() });
    await expect(deployVault(options(), deps(world))).rejects.toMatchObject({ reason: "admin_mismatch" });
    expect(invokeCalls(world)).toEqual([["admin"]]);
  });

  it("stellar contract deploy fails or prints no contract address", async () => {
    const failing = fakeWorld();
    const run = failing.runStellar;
    await expect(
      deployVault(options(), {
        ...deps(failing),
        runStellar: async (args) => {
          if (args[1] === "deploy") throw new Error("insufficient balance");
          return run(args);
        },
      }),
    ).rejects.toMatchObject({ reason: "deploy_failed", message: expect.stringContaining("insufficient balance") });
    const garbage = fakeWorld();
    const run2 = garbage.runStellar;
    await expect(
      deployVault(options(), {
        ...deps(garbage),
        runStellar: async (args) => (args[1] === "deploy" ? "Deployed!\n" : run2(args)),
      }),
    ).rejects.toMatchObject({ reason: "deploy_failed" });
  });

  it("a configuration step fails: stops and says which", async () => {
    const world = fakeWorld();
    const run = world.runStellar;
    await expect(
      deployVault(options(), {
        ...deps(world),
        runStellar: async (args) => {
          if (args.includes("grant_role")) throw new Error("tx failed");
          return run(args);
        },
      }),
    ).rejects.toMatchObject({ reason: "configure_failed", message: expect.stringContaining("grant_role") });
  });
});

it("DeployError carries a reason", () => {
  expect(new DeployError("wasm_mismatch", "x")).toMatchObject({ name: "DeployError", reason: "wasm_mismatch" });
});
