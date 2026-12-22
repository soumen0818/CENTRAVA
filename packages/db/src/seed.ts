// Local development seed (`pnpm db:seed`): one demo organization with sample data, labelled as such
// everywhere it can be seen (design-system.md: "Sample data"). It is safe to run again: every row has
// a fixed ID and is inserted with ON CONFLICT DO NOTHING, so a second run changes nothing.
//
// There are no sample deposits on purpose: a deposit needs chain evidence (an event, a transaction
// hash), and inventing it would put fake chain data next to real data. Make real ones on the local
// network once the indexer runs (P4).
//
// Addresses were derived with @stellar/stellar-sdk 17.5.0 (verification log V38): the XLM contract
// IDs are the real Stellar Asset Contracts; the vault is the contract ID of
// sha256("centrava:sample-data:vault"), which no deployed contract has, and the W addresses encode
// that vault with each customer's routing ID.
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { createPool } from "./pool.js";
import * as schema from "./schema/index.js";

const { assets, customers, depositAddresses, destinationAssets, destinations, organizations } = schema;

export const DEMO_ORGANIZATION = {
  id: "019414c0-0000-7000-8000-00000000d001",
  name: "Demo organization (sample data)",
  slug: "demo-sample-data",
  metadata: JSON.stringify({ sampleData: true }),
} as const;

const DEMO = { orgId: DEMO_ORGANIZATION.id, environment: "testnet" } as const;

/** Native XLM on the networks local development uses. Mainnet is never seeded. */
const CATALOGUE = [
  {
    id: "019414c0-0000-7000-8000-00000000a001",
    network: "stellar:testnet",
    contractId: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
  },
  {
    id: "019414c0-0000-7000-8000-00000000a002",
    network: "stellar:local",
    contractId: "CDMLFMKMMD7MWZP3FKUBZPVHTUEDLSX4BYGYKH4GCESXYHS3IHQ4EIG4",
  },
] as const;

const VAULT = {
  id: "019414c0-0000-7000-8000-00000000b001",
  ...DEMO,
  network: "stellar:testnet",
  kind: "vault_contract",
  address: "CDDXHMBWA3UTOQ7M4DTTN56HQU2VOMX65JOKYW7QLA5NHUM4PZEMGPQ3",
  label: "Sample vault (sample data, not deployed)",
} as const;

const CUSTOMERS = [
  {
    id: "019414c0-0000-7000-8000-00000000c001",
    name: "Alice",
    routingId: 4851162539871203147n,
    address: "WDDXHMBWA3UTOQ7M4DTTN56HQU2VOMX65JOKYW7QLA5NHUM4PZEMGQ2SZKQKBNDPJPCJS",
  },
  {
    id: "019414c0-0000-7000-8000-00000000c002",
    name: "Bob",
    routingId: 6602907245573188821n,
    address: "WDDXHMBWA3UTOQ7M4DTTN56HQU2VOMX65JOKYW7QLA5NHUM4PZEMGW5CHUT7SPRM2X2MS",
  },
  {
    id: "019414c0-0000-7000-8000-00000000c003",
    name: "Carol",
    routingId: 8170546092631954419n,
    address: "WDDXHMBWA3UTOQ7M4DTTN56HQU2VOMX65JOKYW7QLA5NHUM4PZEMG4LDTRQ4ASET6NIGU",
  },
] as const;

export type SeededTable =
  "organizations" | "assets" | "destinations" | "destination_assets" | "customers" | "deposit_addresses";

export interface SeedResult {
  /** Rows inserted per table; all zero when the seed had already run. */
  readonly inserted: Readonly<Record<SeededTable, number>>;
}

export class SeedError extends Error {
  override readonly name = "SeedError";
}

/** Inserts the demo organization and its sample data, as the owner role (`DATABASE_URL_MIGRATE`). */
export async function seedDemo(ownerUrl: string): Promise<SeedResult> {
  const pool = createPool({ url: ownerUrl, applicationName: "centrava-seed", max: 1 });
  const db = drizzle(pool, { schema });
  try {
    return await db.transaction(async (tx) => {
      // The owner is subject to row-level security too (FORCE): act as the demo organization.
      await tx.execute(
        sql`select set_config('app.org_id', ${DEMO.orgId}, true), set_config('app.environment', ${DEMO.environment}, true)`,
      );
      const count = async (rows: Promise<unknown[]>) => (await rows).length;
      const inserted = {
        organizations: 0,
        assets: 0,
        destinations: 0,
        destination_assets: 0,
        customers: 0,
        deposit_addresses: 0,
      };

      inserted.organizations = await count(
        tx.insert(organizations).values(DEMO_ORGANIZATION).onConflictDoNothing().returning({ id: organizations.id }),
      );
      const [organization] = await tx
        .select({ id: organizations.id })
        .from(organizations)
        .where(sql`${organizations.id} = ${DEMO.orgId}`);
      if (organization === undefined) {
        throw new SeedError(
          `another organization already uses the slug "${DEMO_ORGANIZATION.slug}"; nothing was seeded`,
        );
      }

      inserted.assets = await count(
        tx
          .insert(assets)
          .values(
            CATALOGUE.map((asset) => ({
              ...asset,
              kind: "sac_native" as const,
              code: "XLM",
              decimals: 7,
              displaySymbol: "XLM",
              displayName: "Stellar Lumens",
              verified: true,
            })),
          )
          .onConflictDoNothing()
          .returning({ id: assets.id }),
      );
      // The catalogue may already list testnet XLM under another ID; use whichever row exists.
      const [xlm] = await tx
        .select({ id: assets.id })
        .from(assets)
        .where(sql`${assets.network} = 'stellar:testnet' AND ${assets.contractId} = ${CATALOGUE[0].contractId}`);
      if (xlm === undefined) throw new SeedError("testnet XLM is missing from the asset catalogue");

      inserted.destinations = await count(
        tx.insert(destinations).values(VAULT).onConflictDoNothing().returning({ id: destinations.id }),
      );
      inserted.destination_assets = await count(
        tx
          .insert(destinationAssets)
          .values({ ...DEMO, destinationId: VAULT.id, assetId: xlm.id, network: VAULT.network })
          .onConflictDoNothing()
          .returning({ id: destinationAssets.destinationId }),
      );
      inserted.customers = await count(
        tx
          .insert(customers)
          .values(
            CUSTOMERS.map((customer) => ({
              id: customer.id,
              ...DEMO,
              externalRef: `sample-${customer.name.toLowerCase()}`,
              displayName: `${customer.name} (sample data)`,
              metadata: { sampleData: true },
            })),
          )
          .onConflictDoNothing()
          .returning({ id: customers.id }),
      );
      inserted.deposit_addresses = await count(
        tx
          .insert(depositAddresses)
          .values(
            CUSTOMERS.map((customer, index) => ({
              id: `019414c0-0000-7000-8000-00000000e00${index + 1}`,
              ...DEMO,
              customerId: customer.id,
              destinationId: VAULT.id,
              strategy: "stellar.muxed_contract" as const,
              routingId: customer.routingId,
              encodedAddress: customer.address,
              encodingVersion: 1,
            })),
          )
          .onConflictDoNothing()
          .returning({ id: depositAddresses.id }),
      );
      return { inserted };
    });
  } finally {
    await pool.end();
  }
}
