// What `GET /v1/indexer/status` (P5-T11) reads: one aggregate row per network, through
// `indexer_status()` (migration 0022), because centrava_app may not read the indexer's tables.
import { sql } from "drizzle-orm";
import type { indexerStreams } from "../schema/index.js";
import type { Tx } from "../tenant.js";
import type { NetworkId } from "./streams.js";

export interface IndexerStatusRecord {
  networkEpoch: number;
  /** Live streams of the epoch that watch at least one destination. */
  watchedStreams: number;
  /** The worst status among them; null when none is watched. */
  status: (typeof indexerStreams.$inferSelect)["status"] | null;
  /** The slowest of them; null if one has not stored a page yet, or none is watched. */
  cursorLedger: number | null;
  /** Stored events waiting for the processor. */
  pendingEvents: number;
  updatedAt: Date | null;
}

export async function readIndexerStatus(tx: Tx, network: NetworkId): Promise<IndexerStatusRecord> {
  const result = await tx.execute<{
    network_epoch: number;
    watched_streams: number;
    status: IndexerStatusRecord["status"];
    cursor_ledger: number | null;
    pending_events: string;
    updated_at: Date | string | null;
  }>(sql`SELECT * FROM public.indexer_status(${network}::public.network)`);
  const row = result.rows[0];
  if (row === undefined) throw new Error("indexer_status() returned no row");
  return {
    networkEpoch: row.network_epoch,
    watchedStreams: row.watched_streams,
    status: row.status,
    cursorLedger: row.cursor_ledger,
    pendingEvents: Number(row.pending_events),
    updatedAt: row.updated_at === null ? null : new Date(row.updated_at),
  };
}
