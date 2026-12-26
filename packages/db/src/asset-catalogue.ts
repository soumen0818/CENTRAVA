// The assets a new installation offers for a vault's allow-list (`pnpm db:assets`, and the self-hosted
// setup). Only assets whose contract ID was derived from code, issuer and network passphrase belong
// here (fake-token defence, stellar-integration.md §5); apps/indexer/test/asset-catalogue.test.ts derives
// each one again. There is no list for mainnet yet: that is part of the mainnet gate (P12).
import { drizzle } from "drizzle-orm/node-postgres";
import type { NetworkId } from "./indexer/streams.js";
import { createPool } from "./pool.js";
import { assets } from "./schema/index.js";

const XLM = {
  kind: "sac_native",
  code: "XLM",
  issuer: null,
  decimals: 7,
  displaySymbol: "XLM",
  displayName: "Stellar Lumens",
} as const;

export const ASSET_CATALOGUE = [
  {
    id: "019414c0-0000-7000-8000-00000000a001",
    network: "stellar:testnet",
    contractId: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    ...XLM,
  },
  {
    // Circle's test USDC (https://developers.circle.com/stablecoins/usdc-contract-addresses).
    id: "019414c0-0000-7000-8000-00000000a003",
    network: "stellar:testnet",
    contractId: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
    kind: "sac_classic",
    code: "USDC",
    issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
    decimals: 7,
    displaySymbol: "USDC",
    displayName: "USD Coin (test)",
  },
  {
    id: "019414c0-0000-7000-8000-00000000a002",
    network: "stellar:local",
    contractId: "CDMLFMKMMD7MWZP3FKUBZPVHTUEDLSX4BYGYKH4GCESXYHS3IHQ4EIG4",
    ...XLM,
  },
] as const satisfies readonly { network: NetworkId; [column: string]: unknown }[];

export interface CatalogueResult {
  readonly inserted: number;
  readonly total: number;
}

/** Adds the network's assets as the owner role. Rows that exist, under whatever ID, stay as they are. */
export async function addCatalogueAssets(ownerUrl: string, network: NetworkId): Promise<CatalogueResult> {
  const rows = ASSET_CATALOGUE.filter((asset) => asset.network === network);
  if (rows.length === 0) return { inserted: 0, total: 0 };
  const pool = createPool({ url: ownerUrl, applicationName: "centrava-assets", max: 1 });
  try {
    const inserted = await drizzle(pool)
      .insert(assets)
      .values(rows.map((asset) => ({ ...asset, verified: true })))
      .onConflictDoNothing()
      .returning({ id: assets.id });
    return { inserted: inserted.length, total: rows.length };
  } finally {
    await pool.end();
  }
}
