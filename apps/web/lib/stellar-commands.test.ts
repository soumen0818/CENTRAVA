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

  it("are never made for mainnet", () => {
    expect(() => testPaymentCommands({ ...payment, network: "stellar:mainnet" })).toThrow();
    expect(() => deployVaultCommands("stellar:mainnet")).toThrow();
  });
});
