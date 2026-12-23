// What the indexer's metrics and readiness need from the database (plan P4-T08,
// indexer-and-processing §8): the network's live streams and the processor's queue length.
import { and, count, eq } from "drizzle-orm";
import { chainEvents, streamWatches } from "../schema/indexer.js";
import type { SystemDatabase } from "../tenant.js";
import { currentNetworkEpoch, loadLiveStreams, type NetworkId, type StreamRow } from "./streams.js";

export interface MonitoredStream {
  readonly id: string;
  readonly destinationGroup: number;
  readonly status: StreamRow["status"];
  /** Last ledger fully stored; null before the first page. */
  readonly cursorLedger: number | null;
  /** Destinations it watches. A stream watching none reads nothing, so it is never behind. */
  readonly watches: number;
}

export interface IndexerSnapshot {
  readonly networkEpoch: number;
  readonly streams: readonly MonitoredStream[];
  /** Stored events of the epoch waiting for the processor. */
  readonly pendingEvents: number;
}

/** One read-only transaction; the count uses the processor's partial queue index. */
export function readIndexerSnapshot(database: SystemDatabase, network: NetworkId): Promise<IndexerSnapshot> {
  return database.systemTx(async (tx) => {
    const networkEpoch = await currentNetworkEpoch(tx, network);
    const streams = await loadLiveStreams(tx, network, networkEpoch);
    const watchRows = await tx
      .select({ streamId: streamWatches.streamId, watches: count() })
      .from(streamWatches)
      .where(and(eq(streamWatches.network, network), eq(streamWatches.networkEpoch, networkEpoch)))
      .groupBy(streamWatches.streamId);
    const watchCounts = new Map(watchRows.map((r) => [r.streamId, r.watches]));
    const [queue] = await tx
      .select({ pending: count() })
      .from(chainEvents)
      .where(
        and(
          eq(chainEvents.network, network),
          eq(chainEvents.networkEpoch, networkEpoch),
          eq(chainEvents.processingStatus, "pending"),
        ),
      );
    return {
      networkEpoch,
      streams: streams.map((s) => ({
        id: s.id,
        destinationGroup: s.destinationGroup,
        status: s.status,
        cursorLedger: s.cursorLedger,
        watches: watchCounts.get(s.id) ?? 0,
      })),
      pendingEvents: queue?.pending ?? 0,
    };
  });
}
