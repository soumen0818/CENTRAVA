import { describe, expect, it } from "vitest";
import { deployVaultCommands, testPaymentCommands } from "./stellar-commands.js";

const payment = { assetContract: "CASSET", decimals: 7, to: "WADDRESS" } as const;

describe("commands people run themselves", () => {
  it("send exactly one unit, as an integer in the asset's smallest unit", () => {
    expect(testPaymentCommands({ ...payment, network: "stellar:testnet" })).toContain(
      "--network testnet -- transfer --from test-payer --to WADDRESS --amount 10000000",
    );
    // Beyond 2^53: a JavaScript number would print this wrongly.
    expect(testPaymentCommands({ ...payment, decimals: 24, network: "stellar:local" })).toMatch(
      /--amount 1000000000000000000000000$/,
    );
  });

  it("can be run again: an identity is made only when it is missing", () => {
    const network = "stellar:testnet";
    for (const [name, commands] of [
      ["test-payer", testPaymentCommands({ ...payment, network })],
      ["vault-admin", deployVaultCommands(network)],
    ] as const) {
      expect(commands).toContain(
        `stellar keys address ${name} >/dev/null 2>&1 || stellar keys generate ${name}\nstellar keys fund ${name} --network testnet\n`,
      );
    }
  });

  it("deploy a vault: on a local network from the folder the reader has, after the XLM contract", () => {
    const local = deployVaultCommands("stellar:local");
    expect(local).not.toContain("git clone");
    expect(local.indexOf("stellar contract asset deploy --asset native")).toBeGreaterThan(0);
    expect(local.indexOf("stellar contract asset deploy")).toBeLessThan(local.indexOf("pnpm stellar:deploy-vault"));

    const testnet = deployVaultCommands("stellar:testnet");
    expect(testnet).toMatch(/^git clone /);
    expect(testnet).not.toContain("asset deploy"); // it exists there since the network began
  });

  it("are never made for mainnet", () => {
    expect(() => testPaymentCommands({ ...payment, network: "stellar:mainnet" })).toThrow();
    expect(() => deployVaultCommands("stellar:mainnet")).toThrow();
  });
});
