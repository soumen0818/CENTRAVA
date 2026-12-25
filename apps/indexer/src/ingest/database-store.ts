// The ingest worker's store on the real database: the @centrava/db functions, each in its own
// transaction. Used by the app and by the reliability suite, so both run the same wiring.
import {
  applyCatchUp,
  haltStream,
  latestStoredEvent,
  loadStreamWatches,
  readStreamPosition,
  type SystemDatabase,
  storePage,
} from "@centrava/db";
import type { IngestStore } from "./ingest-worker.js";

export function databaseIngestStore(database: SystemDatabase): IngestStore {
  return {
    position: (streamId) => readStreamPosition(database, streamId),
    storePage: (stream, expected, page) => storePage(database, stream, expected, page),
    watches: (stream) => loadStreamWatches(database, stream.id),
    applyCatchUp: (stream, expected, to, watchIds) => applyCatchUp(database, stream, expected, to, watchIds),
    halt: (stream, expected, request) => haltStream(database, stream, expected, request),
    latestEvent: (stream) => latestStoredEvent(database, stream),
  };
}
