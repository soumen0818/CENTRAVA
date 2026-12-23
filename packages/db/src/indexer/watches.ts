// The destination watch set (plan P4-T04, indexer-and-processing.md §2).
//
// Every destination of a network epoch is assigned to one live stream, once, and never moves: a
// stream only ever watches destinations it has read from their first ledger, so moving one could
// skip its history. At most five per stream (one RPC filter each, five filters per request); a new
// stream group is created when the running ones are full.
//
// A new watch starts as `catching_up`. The stream's worker (which holds the lease) then rewinds the
// stream's cursor to just before the watch's first ledger, if the cursor is already past it, and
// marks the watch `watching`, in one transaction (applyCatchUp). Re-reading ledgers is harmless:
// stored events are deduplicated by their ID.
//
// Destinations are watched whatever their status: a paused destination still receives payments
// (FR-DST-4), and money sent to an archived one must not be missed either.
import { createHash } from "node:crypto";
import { newUuid } from "@centrava/core";
import { and, asc, count, eq, inArray, isNull, sql } from "drizzle-orm";
import { destinations, indexerStreams, streamWatches } from "../schema/index.js";
import type { SystemDatabase } from "../tenant.js";
import type { StreamKey } from "./ingest.js";
import { ensureLiveStream, type NetworkId } from "./streams.js";

/** RPC limit: five filters per request, one destination per filter. */
export const DESTINATIONS_PER_STREAM = 5;

export interface StreamWatch {
  readonly id: string;
  readonly destinationId: string;
  readonly address: string;
  readonly watchFromLedger: number | null;
  readonly status: "catching_up" | "watching";
}

export interface AssignResult {
  readonly assigned: readonly { destinationId: string; streamId: string; destinationGroup: number }[];
  /** True when a new stream group had to be created (its stream can be leased right away). */
  readonly createdStream: boolean;
}

function assignmentLockKey(network: NetworkId, networkEpoch: number): string {
  const digest = createHash("sha256").update(`centrava:watch-assignment:${network}:${networkEpoch}`).digest();
  return (digest.readBigUInt64BE(0) & 0x7fff_ffff_ffff_ffffn).toString();
}

/**
 * Assigns every destination of the network epoch that has no watch yet, oldest first. Safe to run
 * from several indexer instances at once: a transaction-level advisory lock serializes them, and
 * the unique destination index is the final guard.
 */
export async function assignDestinations(
  database: SystemDatabase,
  network: NetworkId,
  networkEpoch: number,
): Promise<AssignResult> {
  return database.systemTx(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${assignmentLockKey(network, networkEpoch)}::bigint)`);
    const unwatched = await tx
      .select({ id: destinations.id, address: destinations.address, watchFromLedger: destinations.watchFromLedger })
      .from(destinations)
      .leftJoin(streamWatches, eq(streamWatches.destinationId, destinations.id))
      .where(
        and(eq(destinations.network, network), eq(destinations.networkEpoch, networkEpoch), isNull(streamWatches.id)),
      )
      .orderBy(asc(destinations.createdAt), asc(destinations.id));
    if (unwatched.length === 0) return { assigned: [], createdStream: false };

    const streams = await tx
      .select({
        id: indexerStreams.id,
        destinationGroup: indexerStreams.destinationGroup,
        status: indexerStreams.status,
        watches: count(streamWatches.id),
      })
      .from(indexerStreams)
      .leftJoin(streamWatches, eq(streamWatches.streamId, indexerStreams.id))
      .where(
        and(
          eq(indexerStreams.network, network),
          eq(indexerStreams.networkEpoch, networkEpoch),
          eq(indexerStreams.source, "rpc_events"),
          isNull(indexerStreams.rangeStart),
        ),
      )
      .groupBy(indexerStreams.id, indexerStreams.destinationGroup, indexerStreams.status)
      .orderBy(asc(indexerStreams.destinationGroup));
    const slots = streams.map((s) => ({ ...s, watches: Number(s.watches) }));
    let nextGroup = slots.reduce((max, s) => Math.max(max, s.destinationGroup + 1), 0);

    const assigned: { destinationId: string; streamId: string; destinationGroup: number }[] = [];
    let createdStream = false;
    for (const destination of unwatched) {
      // Only running streams take new destinations: a halted one would leave them unread.
      let target = slots.find((s) => s.status === "running" && s.watches < DESTINATIONS_PER_STREAM);
      if (target === undefined) {
        const stream = await ensureLiveStream(tx, { network, networkEpoch, destinationGroup: nextGroup });
        nextGroup++;
        createdStream = true;
        target = { id: stream.id, destinationGroup: stream.destinationGroup, status: stream.status, watches: 0 };
        slots.push(target);
      }
      await tx.insert(streamWatches).values({
        id: newUuid(),
        network,
        networkEpoch,
        streamId: target.id,
        destinationId: destination.id,
        address: destination.address,
        watchFromLedger: destination.watchFromLedger,
      });
      target.watches++;
      assigned.push({ destinationId: destination.id, streamId: target.id, destinationGroup: target.destinationGroup });
    }
    return { assigned, createdStream };
  });
}

/** The destinations a stream watches, with their catch-up state. */
export async function loadStreamWatches(database: SystemDatabase, streamId: string): Promise<StreamWatch[]> {
  return database.systemTx((tx) =>
    tx
      .select({
        id: streamWatches.id,
        destinationId: streamWatches.destinationId,
        address: streamWatches.address,
        watchFromLedger: streamWatches.watchFromLedger,
        status: streamWatches.status,
      })
      .from(streamWatches)
      .where(eq(streamWatches.streamId, streamId))
      .orderBy(asc(streamWatches.createdAt), asc(streamWatches.id)),
  );
}

export type CatchUpResult =
  | { readonly status: "applied" }
  | { readonly status: "cursor_moved"; readonly cursor: string | null }
  | { readonly status: "not_running" };

/**
 * Moves the stream's cursor to `to` (backwards, to re-read from a new watch's first ledger; or
 * unchanged) and marks `watchIds` as `watching`, in one transaction, only if the stream is still
 * running at `expectedCursor`.
 */
export async function applyCatchUp(
  database: SystemDatabase,
  stream: StreamKey,
  expectedCursor: string | null,
  to: { readonly cursor: string | null; readonly cursorLedger: number | null },
  watchIds: readonly string[],
): Promise<CatchUpResult> {
  if ((to.cursor === null) !== (to.cursorLedger === null)) throw new Error("cursor and cursorLedger go together");
  return database.systemTx(async (tx) => {
    const moved = await tx
      .update(indexerStreams)
      .set({ cursor: to.cursor, cursorLedger: to.cursorLedger, updatedAt: sql`now()` })
      .where(
        and(
          eq(indexerStreams.id, stream.id),
          eq(indexerStreams.status, "running"),
          sql`${indexerStreams.cursor} IS NOT DISTINCT FROM ${expectedCursor}`,
        ),
      )
      .returning({ status: indexerStreams.status });
    if (moved.length !== 1) {
      const [current] = await tx
        .select({ cursor: indexerStreams.cursor, status: indexerStreams.status })
        .from(indexerStreams)
        .where(eq(indexerStreams.id, stream.id));
      return current?.status === "running"
        ? ({ status: "cursor_moved", cursor: current.cursor } as const)
        : ({ status: "not_running" } as const);
    }
    if (watchIds.length > 0) {
      await tx
        .update(streamWatches)
        .set({ status: "watching", updatedAt: sql`now()` })
        .where(and(eq(streamWatches.streamId, stream.id), inArray(streamWatches.id, [...watchIds])));
    }
    return { status: "applied" } as const;
  });
}
