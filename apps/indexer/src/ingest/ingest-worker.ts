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
// retries) end the worker; the supervisor releases the stream and retries after a cool-down. Gap and
// reset handling (halting the stream) arrive with plan P4-T03.
import type { PageToStore, StorePageResult, StreamKey, StreamRow, StreamWorker } from "@centrava/db";
import { type ChainSource, destinationFilter, MAX_FILTERS_PER_REQUEST } from "@centrava/stellar";

/** What the worker needs from the database (the @centrava/db functions, or a fake in tests). */
export interface IngestStore {
  position(streamId: string): Promise<{ cursor: string | null; status: string } | null>;
  storePage(stream: StreamKey, expectedCursor: string | null, page: PageToStore): Promise<StorePageResult>;
  watchedDestinations(stream: StreamRow): Promise<readonly string[]>;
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

    while (!signal.aborted) {
      const addresses = await store.watchedDestinations(stream);
      if (addresses.length === 0) {
        await sleep(pollMs, signal);
        continue;
      }
      if (addresses.length > MAX_FILTERS_PER_REQUEST) {
        throw new Error(`a stream watches at most ${MAX_FILTERS_PER_REQUEST} destinations, got ${addresses.length}`);
      }
      const filters = addresses.map(destinationFilter);
      const page =
        cursor === null
          ? await source.fetchEvents({ filters, limit, startLedger: (await source.health()).oldestLedger })
          : await source.fetchEvents({ filters, limit, cursor });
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
