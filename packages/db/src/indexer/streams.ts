// Indexer streams (indexer-and-processing.md §2–§3): one reading position per network, epoch,
// source and destination group. Used by the indexer through the centrava_system role.
import { newUuid } from "@centrava/core";
import { and, desc, eq, isNull } from "drizzle-orm";
import { indexerStreams } from "../schema/indexer.js";
import type { Tx } from "../tenant.js";

export type StreamRow = typeof indexerStreams.$inferSelect;
export type StreamSource = StreamRow["source"];
export type NetworkId = StreamRow["network"];

/**
 * The network epoch the indexer reads: the highest one any stream of the network has, or 1. A
 * testnet reset moves a network to a new epoch (stellar-integration.md §9, plan P4-T03).
 */
export async function currentNetworkEpoch(tx: Tx, network: NetworkId): Promise<number> {
  const [row] = await tx
    .select({ epoch: indexerStreams.networkEpoch })
    .from(indexerStreams)
    .where(eq(indexerStreams.network, network))
    .orderBy(desc(indexerStreams.networkEpoch))
    .limit(1);
  return row?.epoch ?? 1;
}

/** The live (not backfill) streams of a network epoch, in group order. Halted ones included. */
export async function loadLiveStreams(
  tx: Tx,
  network: NetworkId,
  networkEpoch: number,
  source: StreamSource = "rpc_events",
): Promise<StreamRow[]> {
  return tx
    .select()
    .from(indexerStreams)
    .where(
      and(
        eq(indexerStreams.network, network),
        eq(indexerStreams.networkEpoch, networkEpoch),
        eq(indexerStreams.source, source),
        isNull(indexerStreams.rangeStart),
      ),
    )
    .orderBy(indexerStreams.destinationGroup);
}

/**
 * Returns the live stream of a group, creating it when it does not exist yet. Safe when several
 * instances call it at once: the unique index `indexer_streams_live_unique` decides, the losers
 * read the winner's row.
 */
export async function ensureLiveStream(
  tx: Tx,
  key: { network: NetworkId; networkEpoch: number; destinationGroup: number; source?: StreamSource },
): Promise<StreamRow> {
  const source = key.source ?? "rpc_events";
  await tx
    .insert(indexerStreams)
    // IDs are UUIDv7 made by the application (ADR-0017). A losing insert's ID is simply unused.
    .values({
      id: newUuid(),
      network: key.network,
      networkEpoch: key.networkEpoch,
      source,
      destinationGroup: key.destinationGroup,
    })
    .onConflictDoNothing();
  const [row] = await tx
    .select()
    .from(indexerStreams)
    .where(
      and(
        eq(indexerStreams.network, key.network),
        eq(indexerStreams.networkEpoch, key.networkEpoch),
        eq(indexerStreams.source, source),
        eq(indexerStreams.destinationGroup, key.destinationGroup),
        isNull(indexerStreams.rangeStart),
      ),
    );
  if (row === undefined) throw new Error("live stream missing right after it was ensured");
  return row;
}
