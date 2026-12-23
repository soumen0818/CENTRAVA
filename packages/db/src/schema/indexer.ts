// Indexer state and raw chain evidence (data-model.md §4.4). Not tenant data: only the indexer and
// worker (centrava_system) use these tables.
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  smallint,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { chainColumns, createdAt, primaryId, timestamptz } from "./columns.js";
import { destinations } from "./destinations.js";
import {
  chainEventStatus,
  chainEventType,
  replayStatus,
  streamSource,
  streamStatus,
  streamWatchStatus,
} from "./enums.js";

/** One reading position on a network. The cursor moves only in TX1, together with the raw events. */
export const indexerStreams = pgTable(
  "indexer_streams",
  {
    id: primaryId(),
    ...chainColumns(),
    source: streamSource("source").notNull(),
    /** Destinations are watched in groups, because one RPC request covers at most five. */
    destinationGroup: integer("destination_group").notNull(),
    /** The RPC's opaque cursor; null until the first page is stored. */
    cursor: text("cursor"),
    cursorLedger: integer("cursor_ledger"),
    status: streamStatus("status").notNull().default("running"),
    /** Set only for backfill streams, which read a fixed ledger range. */
    rangeStart: integer("range_start"),
    rangeEnd: integer("range_end"),
    updatedAt: timestamptz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => sql`now()`),
  },
  (t) => [
    // One live stream per group: two would keep two cursors for the same events.
    uniqueIndex("indexer_streams_live_unique")
      .on(t.network, t.networkEpoch, t.source, t.destinationGroup)
      .where(sql`${t.rangeStart} IS NULL`),
    // Target of chain_events_stream_fk.
    unique("indexer_streams_id_network_unique").on(t.id, t.network, t.networkEpoch),
    check("indexer_streams_network_epoch_check", sql`${t.networkEpoch} >= 1`),
    check("indexer_streams_group_check", sql`${t.destinationGroup} >= 0`),
    check("indexer_streams_cursor_check", sql`(${t.cursor} IS NULL) = (${t.cursorLedger} IS NULL)`),
    check(
      "indexer_streams_range_check",
      sql`(${t.rangeStart} IS NULL AND ${t.rangeEnd} IS NULL)
        OR (${t.rangeStart} IS NOT NULL AND ${t.rangeEnd} IS NOT NULL AND ${t.rangeStart} BETWEEN 1 AND ${t.rangeEnd})`,
    ),
  ],
);

/**
 * Raw events exactly as received: the evidence behind every deposit and outflow. The evidence
 * columns can never be updated; only the processing columns change. Anyone can write a contract
 * that emits strange events, so topics and value have no checks: refusing one would stop the stream.
 */
export const chainEvents = pgTable(
  "chain_events",
  {
    id: primaryId(),
    ...chainColumns(),
    streamId: uuid("stream_id").notNull(),
    /** RPC event ID `<19-digit TOID>-<10-digit index>`; text order is chain order (V18). */
    eventId: text("event_id").notNull(),
    ledger: integer("ledger").notNull(),
    ledgerClosedAt: timestamptz("ledger_closed_at").notNull(),
    txHash: text("tx_hash").notNull(),
    operationIndex: integer("operation_index").notNull(),
    eventIndex: integer("event_index").notNull(),
    /** The contract that emitted the event. Never trust it without the allow-list. */
    contractId: text("contract_id").notNull(),
    eventType: chainEventType("event_type").notNull(),
    /** Base64 XDR. */
    topicsXdr: text("topics_xdr").array().notNull(),
    valueXdr: text("value_xdr").notNull(),
    processingStatus: chainEventStatus("processing_status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    decoderVersion: smallint("decoder_version"),
    processedAt: timestamptz("processed_at"),
    ingestedAt: timestamptz("ingested_at").notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "chain_events_stream_fk",
      columns: [t.streamId, t.network, t.networkEpoch],
      foreignColumns: [indexerStreams.id, indexerStreams.network, indexerStreams.networkEpoch],
    }),
    // Makes duplicate pages harmless: INSERT … ON CONFLICT DO NOTHING (TX1).
    unique("chain_events_event_id_unique").on(t.network, t.networkEpoch, t.eventId),
    // Target of the evidence foreign keys on deposits and outflows.
    unique("chain_events_id_network_unique").on(t.id, t.network, t.networkEpoch),
    // The processor's queue, in chain order.
    index("chain_events_pending_idx")
      .on(t.network, t.networkEpoch, t.ledger, t.eventId)
      .where(sql`${t.processingStatus} = 'pending'`),
    // Replays select a ledger range.
    index("chain_events_ledger_idx").on(t.network, t.networkEpoch, t.ledger),
    check("chain_events_network_epoch_check", sql`${t.networkEpoch} >= 1`),
    check("chain_events_event_id_check", sql`${t.eventId} ~ '^[0-9]{19}-[0-9]{10}$'`),
    check("chain_events_tx_hash_check", sql`${t.txHash} ~ '^[0-9a-f]{64}$'`),
    check(
      "chain_events_position_check",
      sql`${t.ledger} >= 1 AND ${t.operationIndex} >= 0 AND ${t.eventIndex} >= 0 AND ${t.attempts} >= 0`,
    ),
    check(
      "chain_events_processed_check",
      sql`${t.processingStatus} IN ('pending', 'failed')
        OR (${t.processedAt} IS NOT NULL AND ${t.decoderVersion} IS NOT NULL)`,
    ),
  ],
);

/**
 * Which destination each stream watches (plan P4-T04). A destination is assigned to one stream
 * once and never moves, so no stream ever starts watching a destination it has not caught up;
 * at most five per stream (one RPC filter each). Indexer state, not tenant data.
 */
export const streamWatches = pgTable(
  "stream_watches",
  {
    id: primaryId(),
    ...chainColumns(),
    streamId: uuid("stream_id").notNull(),
    destinationId: uuid("destination_id").notNull(),
    /** Copied from the destination (addresses never change), so the filter needs no join. */
    address: text("address").notNull(),
    /** Copied from destinations.watch_from_ledger; null: from the oldest ledger the RPC keeps. */
    watchFromLedger: integer("watch_from_ledger"),
    status: streamWatchStatus("status").notNull().default("catching_up"),
    createdAt: createdAt(),
    updatedAt: timestamptz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => sql`now()`),
  },
  (t) => [
    foreignKey({
      name: "stream_watches_stream_fk",
      columns: [t.streamId, t.network, t.networkEpoch],
      foreignColumns: [indexerStreams.id, indexerStreams.network, indexerStreams.networkEpoch],
    }),
    foreignKey({
      name: "stream_watches_destination_fk",
      columns: [t.destinationId, t.network, t.networkEpoch],
      foreignColumns: [destinations.id, destinations.network, destinations.networkEpoch],
    }),
    unique("stream_watches_destination_unique").on(t.destinationId),
    index("stream_watches_stream_idx").on(t.streamId),
    check("stream_watches_address_check", sql`${t.address} ~ '^[CG][A-Z2-7]{55}$'`),
    check("stream_watches_watch_from_ledger_check", sql`${t.watchFromLedger} IS NULL OR ${t.watchFromLedger} >= 1`),
  ],
);

/** The audit record of a replay: who asked to process which ledgers again, and why (FR-IDX-6). */
export const replayRequests = pgTable(
  "replay_requests",
  {
    id: primaryId(),
    ...chainColumns(),
    ledgerFrom: integer("ledger_from").notNull(),
    ledgerTo: integer("ledger_to").notNull(),
    /** Null = every destination on the network. */
    destinationId: uuid("destination_id"),
    requestedBy: uuid("requested_by").notNull(),
    reason: text("reason").notNull(),
    status: replayStatus("status").notNull().default("pending"),
    createdAt: createdAt(),
    completedAt: timestamptz("completed_at"),
    affectedCount: integer("affected_count"),
  },
  (t) => [
    foreignKey({
      name: "replay_requests_destination_fk",
      columns: [t.destinationId, t.network, t.networkEpoch],
      foreignColumns: [destinations.id, destinations.network, destinations.networkEpoch],
    }),
    check("replay_requests_network_epoch_check", sql`${t.networkEpoch} >= 1`),
    check("replay_requests_range_check", sql`${t.ledgerFrom} BETWEEN 1 AND ${t.ledgerTo}`),
    check("replay_requests_reason_check", sql`${t.reason} ~ '[^[:space:]]'`),
    check(
      "replay_requests_completed_check",
      sql`(${t.status} IN ('completed', 'failed')) = (${t.completedAt} IS NOT NULL)`,
    ),
  ],
);
