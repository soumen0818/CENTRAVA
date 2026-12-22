// Stage 1, ingest (indexer-and-processing.md §2, plan P4-T02): one fetched page becomes one
// transaction (TX1):
//
//   INSERT the raw events ... ON CONFLICT (network, network_epoch, event_id) DO NOTHING
//   UPDATE the stream's cursor ... WHERE cursor IS NOT DISTINCT FROM :expected AND status = 'running'
//   pg_notify('chain_events', stream id)          -- delivered only if the transaction commits
//   COMMIT
//
// Raw events and cursor move together: a crash before COMMIT leaves both unchanged (the page is
// fetched again), a crash after COMMIT leaves both advanced (nothing is lost). Duplicate pages are
// harmless because of the unique event ID. The optimistic cursor check is the fence: an instance
// that lost its lease without noticing cannot move a cursor another instance already advanced.
import { newUuid } from "@centrava/core";
import { and, eq, sql } from "drizzle-orm";
import { chainEvents, destinations, indexerStreams } from "../schema/index.js";
import type { SystemDatabase, Tx } from "../tenant.js";
import type { NetworkId } from "./streams.js";

/** One raw event as the chain source returns it (same shape as @centrava/stellar's RawChainEvent). */
export interface PageEvent {
  readonly eventId: string;
  readonly type: string;
  readonly ledger: number;
  readonly ledgerClosedAt: string;
  readonly txHash: string;
  readonly operationIndex: number;
  readonly contractId: string;
  readonly topicsXdr: readonly string[];
  readonly valueXdr: string;
}

export interface PageToStore {
  /** The cursor to store with the events (the RPC's, as received). */
  readonly cursor: string;
  /** The last ledger the cursor covers completely (page.nextLedger − 1). */
  readonly cursorLedger: number;
  readonly events: readonly PageEvent[];
}

export interface StreamKey {
  readonly id: string;
  readonly network: NetworkId;
  readonly networkEpoch: number;
}

export type StorePageResult =
  | { readonly status: "stored"; readonly inserted: number; readonly duplicates: number }
  /** Another instance moved the cursor (or the stream changed): this instance is stale; stop. */
  | { readonly status: "cursor_moved"; readonly cursor: string | null }
  /** The stream is halted (gap, reset) or gone: stop ingesting it. */
  | { readonly status: "not_running"; readonly streamStatus: string | null };

export interface StorePageOptions {
  /** Test seam for crash tests: runs inside the transaction, just before COMMIT. */
  readonly beforeCommit?: () => Promise<void>;
}

const EVENT_ID_PATTERN = /^[0-9]{19}-([0-9]{10})$/;
// 15 columns per row; 500 rows stay far below PostgreSQL's 65,535 parameters per statement.
const ROWS_PER_INSERT = 500;
export const CHAIN_EVENTS_CHANNEL = "chain_events";

class StoreRefused extends Error {}

function rowFor(stream: StreamKey, event: PageEvent): typeof chainEvents.$inferInsert {
  const match = EVENT_ID_PATTERN.exec(event.eventId);
  if (match?.[1] === undefined) throw new StoreRefused(`malformed event ID ${event.eventId}`);
  if (event.type !== "contract" && event.type !== "system") throw new StoreRefused(`unknown event type ${event.type}`);
  return {
    id: newUuid(),
    network: stream.network,
    networkEpoch: stream.networkEpoch,
    streamId: stream.id,
    eventId: event.eventId,
    ledger: event.ledger,
    ledgerClosedAt: new Date(event.ledgerClosedAt),
    txHash: event.txHash,
    operationIndex: event.operationIndex,
    eventIndex: Number(match[1]),
    contractId: event.contractId,
    eventType: event.type,
    topicsXdr: [...event.topicsXdr],
    valueXdr: event.valueXdr,
  };
}

async function insertEvents(tx: Tx, stream: StreamKey, events: readonly PageEvent[]): Promise<number> {
  let inserted = 0;
  for (let i = 0; i < events.length; i += ROWS_PER_INSERT) {
    const rows = events.slice(i, i + ROWS_PER_INSERT).map((event) => rowFor(stream, event));
    const stored = await tx
      .insert(chainEvents)
      .values(rows)
      .onConflictDoNothing({ target: [chainEvents.network, chainEvents.networkEpoch, chainEvents.eventId] })
      .returning({ id: chainEvents.id });
    inserted += stored.length;
  }
  return inserted;
}

/**
 * Stores one page and moves the stream's cursor from `expectedCursor` to `page.cursor`, in one
 * transaction. Returns `cursor_moved` or `not_running` (and stores nothing) when the stream is no
 * longer where this instance left it.
 */
export async function storePage(
  database: SystemDatabase,
  stream: StreamKey,
  expectedCursor: string | null,
  page: PageToStore,
  options: StorePageOptions = {},
): Promise<StorePageResult> {
  if (expectedCursor !== null && page.cursor < expectedCursor) {
    throw new Error("refusing to move a stream cursor backwards");
  }
  try {
    return await database.systemTx(async (tx) => {
      const inserted = await insertEvents(tx, stream, page.events);
      const moved = await tx
        .update(indexerStreams)
        .set({ cursor: page.cursor, cursorLedger: page.cursorLedger, updatedAt: sql`now()` })
        .where(
          and(
            eq(indexerStreams.id, stream.id),
            sql`${indexerStreams.cursor} IS NOT DISTINCT FROM ${expectedCursor}`,
            eq(indexerStreams.status, "running"),
          ),
        )
        .returning({ id: indexerStreams.id });
      if (moved.length !== 1) throw new StoreRefused("stream moved"); // rolls the inserts back too
      await tx.execute(sql`SELECT pg_notify(${CHAIN_EVENTS_CHANNEL}, ${stream.id})`);
      await options.beforeCommit?.();
      return { status: "stored" as const, inserted, duplicates: page.events.length - inserted };
    });
  } catch (error) {
    if (!(error instanceof StoreRefused) || error.message !== "stream moved") throw error;
    const [current] = await database.systemTx((tx) =>
      tx
        .select({ cursor: indexerStreams.cursor, status: indexerStreams.status })
        .from(indexerStreams)
        .where(eq(indexerStreams.id, stream.id)),
    );
    if (current === undefined || current.status !== "running") {
      return { status: "not_running", streamStatus: current?.status ?? null };
    }
    return { status: "cursor_moved", cursor: current.cursor };
  }
}

/** The stream's stored position, read fresh (for a worker that is starting). */
export async function readStreamPosition(
  database: SystemDatabase,
  streamId: string,
): Promise<{ cursor: string | null; status: string } | null> {
  const [row] = await database.systemTx((tx) =>
    tx
      .select({ cursor: indexerStreams.cursor, status: indexerStreams.status })
      .from(indexerStreams)
      .where(eq(indexerStreams.id, streamId)),
  );
  return row ?? null;
}

/**
 * The destination addresses a stream watches: the network epoch's active destinations, oldest
 * first, `perGroup` per destination group (one RPC filter each; five per request). The watch set
 * refresh and catch-up for new destinations come with plan P4-T04.
 */
export async function loadWatchedDestinations(
  database: SystemDatabase,
  stream: StreamKey & { readonly destinationGroup: number },
  perGroup = 5,
): Promise<string[]> {
  const rows = await database.systemTx((tx) =>
    tx
      .select({ address: destinations.address })
      .from(destinations)
      .where(
        and(
          eq(destinations.network, stream.network),
          eq(destinations.networkEpoch, stream.networkEpoch),
          eq(destinations.status, "active"),
        ),
      )
      .orderBy(destinations.createdAt, destinations.id)
      .limit(perGroup)
      .offset(stream.destinationGroup * perGroup),
  );
  return rows.map((row) => row.address);
}
