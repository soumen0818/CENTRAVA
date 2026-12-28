// The organization, the asset catalogue, destinations and their asset allow-lists, for the API
// (P5-T08, data-model.md §4.2). Every function runs inside `tenantTx` as centrava_app, so row-level
// security limits each statement to the principal's organization and environment; `assets` is a
// global catalogue that centrava_app can only read.
import { and, asc, count, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { assets, destinationAssets, destinations, organizations } from "./schema/index.js";
import type { Environment, Tx } from "./tenant.js";

export type DestinationNetwork = (typeof destinations.$inferSelect)["network"];
export type DestinationStatus = (typeof destinations.$inferSelect)["status"];

export interface OrganizationRecord {
  id: string;
  name: string;
  slug: string;
  mainnetEnabled: boolean;
  require2fa: boolean;
  createdAt: Date;
}

/** The principal's organization (row-level security shows no other). */
export async function loadOrganization(tx: Tx): Promise<OrganizationRecord | undefined> {
  const [row] = await tx
    .select({
      id: organizations.id,
      name: organizations.name,
      slug: organizations.slug,
      mainnetEnabled: organizations.mainnetEnabled,
      require2fa: organizations.require2fa,
      createdAt: organizations.createdAt,
    })
    .from(organizations)
    .limit(1);
  return row;
}

export interface AssetRecord {
  id: string;
  network: DestinationNetwork;
  networkEpoch: number;
  contractId: string;
  kind: (typeof assets.$inferSelect)["kind"];
  code: string;
  issuer: string | null;
  decimals: number;
  displaySymbol: string;
  displayName: string;
  verified: boolean;
}

const ASSET = {
  id: assets.id,
  network: assets.network,
  networkEpoch: assets.networkEpoch,
  contractId: assets.contractId,
  kind: assets.kind,
  code: assets.code,
  issuer: assets.issuer,
  decimals: assets.decimals,
  displaySymbol: assets.displaySymbol,
  displayName: assets.displayName,
  verified: assets.verified,
};

/** The catalogue of one network epoch, by symbol. */
export async function listAssets(tx: Tx, network: DestinationNetwork, networkEpoch: number): Promise<AssetRecord[]> {
  return tx
    .select(ASSET)
    .from(assets)
    .where(and(eq(assets.network, network), eq(assets.networkEpoch, networkEpoch)))
    .orderBy(asc(assets.displaySymbol), asc(assets.id));
}

export async function findAsset(tx: Tx, id: string): Promise<AssetRecord | undefined> {
  const [row] = await tx.select(ASSET).from(assets).where(eq(assets.id, id)).limit(1);
  return row;
}

/** An asset on a destination's allow-list (enabled entries only). */
export interface AllowedAsset {
  id: string;
  displaySymbol: string;
  contractId: string;
  decimals: number;
}

export interface DestinationRecord {
  id: string;
  environment: "testnet" | "mainnet";
  network: DestinationNetwork;
  networkEpoch: number;
  kind: (typeof destinations.$inferSelect)["kind"];
  address: string;
  label: string;
  status: DestinationStatus;
  watchFromLedger: number | null;
  createdAt: Date;
  allowedAssets: AllowedAsset[];
}

const DESTINATION = {
  id: destinations.id,
  environment: destinations.environment,
  network: destinations.network,
  networkEpoch: destinations.networkEpoch,
  kind: destinations.kind,
  address: destinations.address,
  label: destinations.label,
  status: destinations.status,
  watchFromLedger: destinations.watchFromLedger,
  createdAt: destinations.createdAt,
};

/** Adds each destination's enabled allow-list entries, by symbol. */
async function withAllowedAssets(
  tx: Tx,
  rows: Omit<DestinationRecord, "allowedAssets">[],
): Promise<DestinationRecord[]> {
  if (rows.length === 0) return [];
  const entries = await tx
    .select({
      destinationId: destinationAssets.destinationId,
      id: assets.id,
      displaySymbol: assets.displaySymbol,
      contractId: assets.contractId,
      decimals: assets.decimals,
    })
    .from(destinationAssets)
    .innerJoin(assets, eq(assets.id, destinationAssets.assetId))
    .where(
      and(
        inArray(
          destinationAssets.destinationId,
          rows.map((row) => row.id),
        ),
        eq(destinationAssets.enabled, true),
      ),
    )
    .orderBy(asc(assets.displaySymbol), asc(assets.id));
  return rows.map((row) => ({
    ...row,
    allowedAssets: entries
      .filter((entry) => entry.destinationId === row.id)
      .map(({ destinationId: _destination, ...asset }) => asset),
  }));
}

export interface NewDestination {
  id: string;
  orgId: string;
  environment: "testnet" | "mainnet";
  network: DestinationNetwork;
  networkEpoch: number;
  kind: "vault_contract";
  address: string;
  label: string;
  /** The user or API key registering it. */
  createdBy: string;
  watchFromLedger: number;
}

/** The tenant's destinations in this environment, archived ones included (they are still watched). */
export async function countDestinations(tx: Tx): Promise<number> {
  const [row] = await tx.select({ total: count() }).from(destinations);
  return row?.total ?? 0;
}

/** Until the transaction ends, no other request of the tenant can pass the same limit check. */
export async function lockDestinationCreation(tx: Tx, orgId: string, environment: Environment): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`centrava.destinations:${orgId}:${environment}`}, 0))`,
  );
}

/**
 * Stores a new destination. Returns undefined when the address is already registered on this
 * network epoch, by this or any other organization (the unique key is global, data-model.md §4.2);
 * which one is never revealed.
 */
export async function insertDestination(tx: Tx, destination: NewDestination): Promise<DestinationRecord | undefined> {
  const [row] = await tx
    .insert(destinations)
    .values(destination)
    .onConflictDoNothing({ target: [destinations.network, destinations.networkEpoch, destinations.address] })
    .returning(DESTINATION);
  return row === undefined ? undefined : { ...row, allowedAssets: [] };
}

/** A page of the tenant's destinations, newest first (UUIDv7 IDs are time-ordered). */
export async function listDestinations(
  tx: Tx,
  options: { limit: number; startingAfter?: string | undefined },
): Promise<{ destinations: DestinationRecord[]; hasMore: boolean }> {
  const rows = await tx
    .select(DESTINATION)
    .from(destinations)
    .where(options.startingAfter === undefined ? undefined : lt(destinations.id, options.startingAfter))
    .orderBy(desc(destinations.id))
    .limit(options.limit + 1);
  const page = rows.slice(0, options.limit);
  return { destinations: await withAllowedAssets(tx, page), hasMore: rows.length > options.limit };
}

/** One destination of the tenant; `lock` holds its row until the transaction ends. */
export async function findDestination(
  tx: Tx,
  id: string,
  options: { lock?: boolean } = {},
): Promise<DestinationRecord | undefined> {
  const query = tx.select(DESTINATION).from(destinations).where(eq(destinations.id, id)).limit(1);
  const [row] = options.lock === true ? await query.for("update") : await query;
  if (row === undefined) return undefined;
  const [withAssets] = await withAllowedAssets(tx, [row]);
  return withAssets;
}

/** Changes the label and/or status (the only columns centrava_app may update). */
export async function updateDestination(
  tx: Tx,
  id: string,
  changes: { label?: string | undefined; status?: DestinationStatus | undefined },
): Promise<void> {
  const set: { label?: string; status?: DestinationStatus } = {};
  if (changes.label !== undefined) set.label = changes.label;
  if (changes.status !== undefined) set.status = changes.status;
  if (Object.keys(set).length === 0) return;
  await tx.update(destinations).set(set).where(eq(destinations.id, id));
}

/**
 * Puts an asset on a destination's allow-list, or enables it again. Returns false when it was
 * already enabled. A re-enabled entry keeps who first added it; the audit log has each change.
 */
export async function allowDestinationAsset(
  tx: Tx,
  entry: {
    orgId: string;
    environment: "testnet" | "mainnet";
    destinationId: string;
    assetId: string;
    network: DestinationNetwork;
    networkEpoch: number;
    addedBy: string;
  },
): Promise<boolean> {
  const rows = await tx
    .insert(destinationAssets)
    .values({ ...entry, enabled: true })
    .onConflictDoUpdate({
      target: [destinationAssets.destinationId, destinationAssets.assetId],
      set: { enabled: true },
      setWhere: eq(destinationAssets.enabled, false),
    })
    .returning({ destinationId: destinationAssets.destinationId });
  return rows.length === 1;
}

/** Disables an allow-list entry (entries are never deleted). Returns false when it was not enabled. */
export async function disallowDestinationAsset(tx: Tx, destinationId: string, assetId: string): Promise<boolean> {
  const rows = await tx
    .update(destinationAssets)
    .set({ enabled: false })
    .where(
      and(
        eq(destinationAssets.destinationId, destinationId),
        eq(destinationAssets.assetId, assetId),
        eq(destinationAssets.enabled, true),
      ),
    )
    .returning({ destinationId: destinationAssets.destinationId });
  return rows.length === 1;
}

export interface CatchUpReplay {
  id: string;
  ledgerFrom: number;
  ledgerTo: number;
}

/**
 * Right after a destination is registered (and committed): records a replay of its first ledgers
 * if events naming it were stored before it existed (verification log O15; migration 0019).
 * Returns the replay, or undefined when none is needed.
 */
export async function requestDestinationCatchUpReplay(
  tx: Tx,
  input: { destinationId: string; replayId: string; requestedBy: string },
): Promise<CatchUpReplay | undefined> {
  const result = await tx.execute<{ replay_id: string; ledger_from: number; ledger_to: number }>(
    sql`select replay_id, ledger_from, ledger_to from public.request_destination_catch_up_replay(${input.destinationId}::uuid, ${input.replayId}::uuid, ${input.requestedBy}::uuid)`,
  );
  const row = result.rows[0];
  return row === undefined ? undefined : { id: row.replay_id, ledgerFrom: row.ledger_from, ledgerTo: row.ledger_to };
}
