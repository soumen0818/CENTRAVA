// The built-in asset list may call an asset "verified" only if its contract is the one the network
// derives from the asset itself. @centrava/db cannot check that (it does not know Stellar), so this app
// does, which uses both.
import { STELLAR_PASSPHRASES } from "@centrava/core/env";
import { ASSET_CATALOGUE } from "@centrava/db";
import { classicAsset, deriveSacContractId, nativeAsset } from "@centrava/stellar";
import { expect, it } from "vitest";

it.each(ASSET_CATALOGUE)("$network $code has the contract its asset leads to", (asset) => {
  const network = asset.network === "stellar:testnet" ? "testnet" : "local";
  const parsed = asset.issuer === null ? nativeAsset() : classicAsset(asset.code, asset.issuer);
  expect(deriveSacContractId(parsed, STELLAR_PASSPHRASES[network])).toBe(asset.contractId);
});

it("lists nothing for mainnet (plan P12)", () => {
  expect(ASSET_CATALOGUE.map((asset) => asset.network)).not.toContain("stellar:mainnet");
});
