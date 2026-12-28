// The ingest worker (Stage 1, plan P4-T02): runs one leased stream.
//
//   loop:
//     watched destinations → filters (one per destination, at most five per request)
//     fetch the next page from the chain source (from the stored cursor; a new stream starts at the
//       oldest ledger the RPC still keeps, so nothing retrievable is missed)
//     stop here if the lease was lost while fetching: never write after losing it
//     TX1: store the events and move the cursor together (storePage), notify the processor
//     fetch again at once until caught up; then poll every 2 s
//
// It never decodes business meaning (that is Stage 2). Errors from the source (after its own
// retries) end the worker; the supervisor releases the stream and retries after a cool-down.
//
// It never skips ledgers (plan P4-T03, FR-IDX-5). Instead it halts the stream with a critical
// platform exception when:
//   gap    the RPC no longer keeps the ledgers the cursor needs (`retention_gap`)
//   reset  the network is far behind the cursor (testnet reset), or, when the worker starts, the
//          stream's last stored event is no longer on chain with the same transaction hash (a reset
//          whose new chain already grew past the cursor while the indexer was down)
//
// New destinations (plan P4-T04): the watch set is read before every fetch, so a destination
// assigned to this stream is picked up within one poll. A new watch is `catching_up`: if the
// cursor is already past its first ledger, the worker rewinds the cursor to just before it (events
// read again are deduplicated), so no payment to a new destination is missed; if that ledger is no
// longer kept by the RPC, the stream halts with a gap instead.
import type {
  CatchUpResult,
  HaltRequest,
  HaltResult,
  PageToStore,
  StorePageResult,
  StreamKey,
  StreamRow,
  StreamWatch,
  StreamWorker,
} from "@centrava/db";
import {
  type ChainSource,
  type ChainSourceError,
  destinationFilter,
  type EventPage,
  endOfLedgerCursor,
  type FetchEventsRequest,
  isChainSourceError,
  MAX_FILTERS_PER_REQUEST,
  MAX_SEGMENTS_PER_PATTERN,
  parseCursor,
} from "@centrava/stellar";

/** What the worker needs from the database (the @centrava/db functions, or a fake in tests). */
export interface IngestStore {
  position(streamId: string): Promise<{ cursor: string | null; status: string } | null>;
  storePage(stream: StreamKey, expectedCursor: string | null, page: PageToStore): Promise<StorePageResult>;
  /** The destinations this stream watches (assigned once, at most five; plan P4-T04). */
  watches(stream: StreamRow): Promise<readonly StreamWatch[]>;
  /** Moves the cursor (to re-read from a new watch's first ledger) and marks the watches caught up. */
  applyCatchUp(
    stream: StreamKey,
    expectedCursor: string | null,
    to: { cursor: string | null; cursorLedger: number | null },
    watchIds: readonly string[],
  ): Promise<CatchUpResult>;
  halt(stream: StreamKey, expectedCursor: string | null, request: HaltRequest): Promise<HaltResult>;
  latestEvent(stream: StreamKey): Promise<{
    eventId: string;
    ledger: number;
    txHash: string;
    contractId: string;
    eventType: "contract" | "system";
    topicsXdr: readonly string[];
  } | null>;
}

export interface HaltReport {
  readonly streamId: string;
  readonly reason: HaltRequest["reason"];
  readonly title: string;
  readonly halted: boolean;
}

export interface IngestPageReport {
  readonly streamId: string;
  readonly inserted: number;
  readonly duplicates: number;
  readonly cursorLedger: number;
  readonly latestLedger: number;
  readonly caughtUp: boolean;
}

export interface IngestWorkerOptions {
  readonly source: ChainSource;
  readonly store: IngestStore;
  /** Events per request (RPC maximum 10,000). Default 1,000. */
  readonly pageLimit?: number;
  /** Wait between polls once caught up, or while there is nothing to watch. Default 2 s. */
  readonly pollIntervalMs?: number;
  readonly onPage?: (report: IngestPageReport) => void;
  readonly onHalt?: (report: HaltReport) => void;
  /**
   * How far the network may be behind the cursor before it counts as a reset rather than a lagging
   * RPC node (which the source retries). Default 100 ledgers (~8 min on testnet).
   */
  readonly resetToleranceLedgers?: number;
  /** Injected in tests. Must resolve early when the signal aborts. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** Another instance advanced the stream: this one is stale and must stop. */
export class StaleStreamError extends Error {
  override readonly name = "StaleStreamError";
}

export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
  });
}

export function createIngestWorker(options: IngestWorkerOptions): StreamWorker {
  const { source, store } = options;
  const limit = options.pageLimit ?? 1_000;
  const pollMs = options.pollIntervalMs ?? 2_000;
  const sleep = options.sleep ?? abortableSleep;

  return async (stream, signal) => {
    if (stream.network !== source.network) {
      throw new Error(`stream is on ${stream.network} but the chain source reads ${source.network}`);
    }
    const position = await store.position(stream.id);
    if (position === null || position.status !== "running") return;
    let cursor = position.cursor;
    const tolerance = options.resetToleranceLedgers ?? 100;

    const halt = async (request: HaltRequest): Promise<void> => {
      const result = await store.halt(stream, cursor, request);
      options.onHalt?.({ streamId: stream.id, reason: request.reason, title: request.title, halted: result.halted });
    };
    const label = `${stream.network} stream ${stream.destinationGroup}`;
    const resetRequest = (error: ChainSourceError, context: string): HaltRequest => ({
      reason: "halted_reset",
      title: `${label}: the network is at ledger ${error.details.latestLedger}, behind ledger ${error.details.requestedLedger} (${context}; testnet reset?)`,
      details: {
        requestedLedger: error.details.requestedLedger ?? null,
        latestLedger: error.details.latestLedger ?? null,
        oldestLedger: error.details.oldestLedger ?? null,
        rpc: error.details.rpc ?? null,
      },
    });
    /** A reset, not lag: the network is more than `tolerance` ledgers behind what we asked for. */
    const isReset = (error: unknown): error is ChainSourceError =>
      isChainSourceError(error, "ahead_of_node") &&
      (error.details.requestedLedger ?? 0) - (error.details.latestLedger ?? Number.MAX_SAFE_INTEGER) > tolerance;

    /**
     * Looks for the stream's newest stored event on chain, with an exact filter (its contract and
     * topics). Returns a halt request when it is gone or has another transaction hash; null when it
     * is still there, or when it cannot be checked (older than the RPC keeps).
     */
    async function chainChanged(key: StreamKey): Promise<HaltRequest | null> {
      const last = await store.latestEvent(key);
      if (last === null || last.topicsXdr.length === 0 || last.topicsXdr.length > MAX_SEGMENTS_PER_PATTERN) return null;
      const request: FetchEventsRequest = {
        filters: [{ type: last.eventType, contractIds: [last.contractId], topics: [[...last.topicsXdr]] }],
        limit: 1_000,
        startLedger: last.ledger,
      };
      let check: EventPage;
      try {
        check = await source.fetchEvents(request);
      } catch (error) {
        if (isChainSourceError(error, "retention_gap")) return null; // too old to check; the cursor check decides
        if (isReset(error)) return resetRequest(error, "the stream's last stored event is ahead of the network");
        throw error;
      }
      const found = check.events.find((event) => event.eventId === last.eventId);
      if (found !== undefined && found.txHash === last.txHash) return null;
      const lastSeen = check.events.at(-1)?.eventId;
      if (
        found === undefined &&
        check.events.length === request.limit &&
        lastSeen !== undefined &&
        lastSeen < last.eventId
      ) {
        return null; // too many events at that ledger to tell; never halt on a guess
      }
      return {
        reason: "halted_reset",
        title: `${label}: event ${last.eventId} stored from ledger ${last.ledger} is no longer on chain with the same transaction (testnet reset?)`,
        details: {
          storedEventId: last.eventId,
          storedTxHash: last.txHash,
          foundTxHash: found?.txHash ?? null,
          ledger: last.ledger,
          latestLedger: check.latestLedger,
          rpc: check.rpc,
        },
      };
    }

    // A stream that has read before: is the chain still the one it read? (Reset while we were down.)
    if (cursor !== null) {
      const changed = await chainChanged(stream);
      if (changed !== null) return halt(changed);
    }

    /**
     * Catches new watches up: rewinds the cursor to just before the earliest first ledger when it is
     * already past it. Returns false when the worker must stop (halted, or the stream moved on).
     */
    async function catchUp(watches: readonly StreamWatch[], pending: readonly StreamWatch[]): Promise<boolean> {
      const { oldestLedger } = await source.health();
      const known = pending.map((w) => w.watchFromLedger).filter((l): l is number => l !== null);
      const lost = known.filter((ledger) => ledger < oldestLedger);
      if (lost.length > 0) {
        const first = Math.min(...lost);
        await halt({
          reason: "halted_gap",
          title: `${label}: a new destination's payments from ledger ${first} cannot be read, the RPC keeps ledger ${oldestLedger} and later (retention gap)`,
          details: { neededLedger: first, oldestLedger, latestLedger: null, rpc: null },
        });
        return false;
      }
      // Unknown first ledger: from the oldest one the RPC still keeps.
      const start = Math.min(...pending.map((w) => w.watchFromLedger ?? oldestLedger));
      const next = cursor === null ? null : (parseCursor(cursor)?.nextLedger ?? null);
      let to: { cursor: string | null; cursorLedger: number | null };
      if (cursor === null || next === null) {
        // Nothing read yet: start at the first ledger any of its watches needs, also one that was marked before the
        // worker stopped. When that is not known or not kept, read everything the RPC still has.
        const first = Math.min(...watches.map((w) => w.watchFromLedger ?? 0));
        to =
          first >= 2 && first >= oldestLedger
            ? { cursor: endOfLedgerCursor(first - 1), cursorLedger: first - 1 }
            : { cursor: null, cursorLedger: null };
      } else if (start >= next) {
        to = { cursor, cursorLedger: next - 1 }; // not reached yet: nothing to re-read
      } else {
        to =
          start >= 2
            ? { cursor: endOfLedgerCursor(start - 1), cursorLedger: start - 1 }
            : { cursor: null, cursorLedger: null };
      }
      const result = await store.applyCatchUp(
        stream,
        cursor,
        to,
        pending.map((w) => w.id),
      );
      if (result.status === "not_running") return false;
      if (result.status === "cursor_moved")
        throw new StaleStreamError(`stream ${stream.id} was advanced by another instance`);
      cursor = to.cursor;
      return true;
    }

    // Set when the RPC refused the cursor although every ledger after it is still kept (V54): the next
    // fetch reads on from this ledger by number. Re-reading part of a ledger is harmless (TX1).
    let readFrom: number | null = null;
    while (!signal.aborted) {
      const watches = await store.watches(stream);
      if (watches.length === 0) {
        await sleep(pollMs, signal);
        continue;
      }
      if (watches.length > MAX_FILTERS_PER_REQUEST) {
        throw new Error(`a stream watches at most ${MAX_FILTERS_PER_REQUEST} destinations, got ${watches.length}`);
      }
      const pending = watches.filter((w) => w.status === "catching_up");
      if (pending.length > 0 && !(await catchUp(watches, pending))) return;
      const filters = watches.map((w) => destinationFilter(w.address));
      let page: EventPage;
      try {
        if (readFrom !== null) {
          page = await source.fetchEvents({ filters, limit, startLedger: readFrom });
        } else {
          page =
            cursor === null
              ? await source.fetchEvents({ filters, limit, startLedger: (await source.health()).oldestLedger })
              : await source.fetchEvents({ filters, limit, cursor });
        }
      } catch (error) {
        if (isChainSourceError(error, "retention_gap")) {
          // A stream that never read anything has lost nothing: the oldest ledger just moved on
          // between the health check and the fetch. Ask again.
          if (cursor === null) continue;
          const needed = error.details.requestedLedger ?? null;
          const oldest = error.details.oldestLedger ?? null;
          // The RPC starts a cursor request at the cursor's own ledger, so a cursor just before its
          // window is refused even though nothing after it was lost. Not a gap: read on by number.
          if (readFrom === null && needed !== null && oldest !== null && needed >= oldest) {
            readFrom = needed;
            continue;
          }
          return halt({
            reason: "halted_gap",
            title: `${label}: ledgers ${needed}–${oldest === null ? "?" : oldest - 1} are no longer kept by the RPC (retention gap)`,
            details: {
              neededLedger: needed,
              oldestLedger: oldest,
              latestLedger: error.details.latestLedger ?? null,
              rpc: error.details.rpc ?? null,
            },
          });
        }
        if (isReset(error)) return halt(resetRequest(error, "the stream's cursor is ahead of the network"));
        throw error;
      }
      if (signal.aborted) return; // the lease was lost while fetching: never write after that

      if (page.events.length === 0 && page.cursor === cursor) {
        await sleep(pollMs, signal); // caught up and nothing new: no write
        continue;
      }
      const cursorLedger = page.nextLedger - 1;
      const result = await store.storePage(stream, cursor, { cursor: page.cursor, cursorLedger, events: page.events });
      if (result.status === "not_running") return;
      if (result.status === "cursor_moved") {
        throw new StaleStreamError(`stream ${stream.id} was advanced by another instance`);
      }
      cursor = page.cursor;
      readFrom = null; // the stored cursor is inside the RPC's window again
      options.onPage?.({
        streamId: stream.id,
        inserted: result.inserted,
        duplicates: result.duplicates,
        cursorLedger,
        latestLedger: page.latestLedger,
        caughtUp: page.caughtUp,
      });
      // The RPC scans at most 10,000 ledgers per call: keep going until caught up (V43).
      if (page.caughtUp && page.events.length < limit) await sleep(pollMs, signal);
    }
  };
}
