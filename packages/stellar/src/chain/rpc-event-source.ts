// The chain source interface and its RPC implementation (stellar-integration.md §5).
//
// `RpcEventSource` calls the RPC's raw `getEvents` (base64 XDR kept as received, the evidence we
// store) and checks every answer before the indexer sees it: shape, chain order, and a cursor that
// never moves backwards. Transient failures are retried with backoff, rotating through the primary
// and fallback RPCs. Fatal conditions (a retention gap) are thrown at once and never skipped.
import type { rpc } from "@stellar/stellar-sdk";
import { rawChainEventFromRpc } from "../events/decode-event.js";
import type { RawChainEvent } from "../events/decoded-event.js";
import { createRpcClient, type NetworkConfig, rpcOrigin } from "../network.js";
import { compareCursors, isCursor, MAX_CURSOR_LEDGER, parseCursor } from "./cursor.js";
import { ChainSourceError, classifyRpcError } from "./errors.js";
import { type EventFilter, filterProblem } from "./filters.js";
import { type NetworkGuard, networkGuard } from "./network-guard.js";
import { type RetryOptions, withRetry } from "./retry.js";

export interface ChainHealth {
  readonly latestLedger: number;
  readonly oldestLedger: number;
  /** Origin of the RPC that answered. */
  readonly rpc: string;
}

/** Start at a ledger (first fetch of a stream) or continue from a stored cursor. Never both. */
export type FetchEventsRequest = {
  readonly filters: readonly EventFilter[];
  /** 1 to 10,000. */
  readonly limit: number;
} & (
  | { readonly startLedger: number; readonly cursor?: never }
  | { readonly cursor: string; readonly startLedger?: never }
);

export interface EventPage {
  /** In chain order, each in the form stored in `chain_events`. */
  readonly events: readonly RawChainEvent[];
  /** Store this with the events (in the same transaction) and continue from it. */
  readonly cursor: string;
  /** The first ledger whose events this page may not include yet. */
  readonly nextLedger: number;
  readonly latestLedger: number;
  readonly oldestLedger: number;
  /** True when every ledger up to `latestLedger` was scanned. Otherwise fetch again at once. */
  readonly caughtUp: boolean;
  /** Events the RPC sent again (at or before the request cursor, or repeated): dropped. For metrics. */
  readonly duplicatesDropped: number;
  readonly rpc: string;
}

/** Where events come from (MVP: RpcEventSource; later a ledger-metadata source). */
export interface ChainSource {
  /** e.g. `stellar:testnet`. */
  readonly network: string;
  health(): Promise<ChainHealth>;
  fetchEvents(request: FetchEventsRequest): Promise<EventPage>;
}

/** The part of the SDK `rpc.Server` this source uses (a fake chain implements it in tests). */
export interface EventsRpcClient {
  _getEvents(request: rpc.Api.GetEventsRequest): Promise<rpc.Api.RawGetEventsResponse>;
  getHealth(): Promise<rpc.Api.GetHealthResponse>;
}

export interface RpcEndpoint {
  /** Safe to log: scheme and host only. */
  readonly origin: string;
  readonly client: EventsRpcClient;
  /** Awaited before every call; rejects while the RPC has not proved its network. */
  readonly guard?: NetworkGuard;
}

export const MAX_EVENTS_PER_PAGE = 10_000;
const EVENT_ID_PATTERN = /^([0-9]{19})-[0-9]{10}$/;
const TX_HASH_PATTERN = /^[0-9a-f]{64}$/;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function isLedger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= MAX_CURSOR_LEDGER;
}

function invalid(rpcName: string, problem: string): ChainSourceError {
  return new ChainSourceError("invalid_response", `${rpcName} sent an invalid getEvents answer: ${problem}`, {
    rpc: rpcName,
  });
}

function checkRequest(request: FetchEventsRequest): number {
  const problem = filterProblem(request.filters);
  if (problem !== null) throw new ChainSourceError("invalid_request", problem);
  if (!Number.isInteger(request.limit) || request.limit < 1 || request.limit > MAX_EVENTS_PER_PAGE) {
    throw new ChainSourceError("invalid_request", `limit must be from 1 to ${MAX_EVENTS_PER_PAGE}`);
  }
  const hasStart = request.startLedger !== undefined;
  const hasCursor = request.cursor !== undefined;
  if (hasStart === hasCursor) throw new ChainSourceError("invalid_request", "give either startLedger or cursor");
  if (hasStart) {
    if (!isLedger(request.startLedger)) throw new ChainSourceError("invalid_request", "startLedger is not a ledger");
    return request.startLedger;
  }
  const position = parseCursor(request.cursor as string);
  if (position === null) throw new ChainSourceError("invalid_request", "cursor is malformed");
  return position.nextLedger;
}

/** Turns one raw event of a getEvents answer into the stored form, or says what is wrong with it. */
function storedEvent(raw: unknown): RawChainEvent | string {
  if (!isRecord(raw)) return "an event is not an object";
  const { id, type, ledger, ledgerClosedAt, txHash, operationIndex, contractId, topic, value } = raw;
  const match = typeof id === "string" ? EVENT_ID_PATTERN.exec(id) : null;
  if (match?.[1] === undefined) return "an event ID is malformed";
  if (!isLedger(ledger) || BigInt(match[1]) >> 32n !== BigInt(ledger)) return "an event ledger does not match its ID";
  if (typeof txHash !== "string" || !TX_HASH_PATTERN.test(txHash)) return "an event transaction hash is malformed";
  if (typeof operationIndex !== "number" || !Number.isSafeInteger(operationIndex) || operationIndex < 0) {
    return "an event operation index is malformed";
  }
  // TOID = ledger << 32 | tx << 12 | op, with op counted from 0 (V46).
  if (Number(BigInt(match[1]) & 0xfffn) !== operationIndex) return "an event operation index does not match its ID";
  if (typeof type !== "string" || typeof ledgerClosedAt !== "string" || typeof contractId !== "string") {
    return "an event is missing type, close time or contract";
  }
  if (topic !== undefined && !(Array.isArray(topic) && topic.every((t) => typeof t === "string"))) {
    return "an event's topics are not strings";
  }
  if (typeof value !== "string") return "an event value is not a string";
  return rawChainEventFromRpc({
    id: id as string,
    type,
    ledger,
    ledgerClosedAt,
    txHash,
    operationIndex,
    contractId,
    value,
    ...(topic === undefined ? {} : { topic: topic as string[] }),
  });
}

function checkedPage(answer: unknown, request: FetchEventsRequest, rpcName: string): EventPage {
  if (!isRecord(answer)) throw invalid(rpcName, "not an object");
  const { events: rawEvents, cursor, latestLedger, oldestLedger } = answer;
  if (!isLedger(latestLedger) || !isLedger(oldestLedger) || oldestLedger > latestLedger) {
    throw invalid(rpcName, "ledger range is malformed");
  }
  if (!isCursor(cursor)) throw invalid(rpcName, "cursor is malformed");
  const position = parseCursor(cursor);
  if (position === null) throw invalid(rpcName, "cursor is malformed");
  if (position.nextLedger > latestLedger + 1) throw invalid(rpcName, "cursor is beyond the latest ledger");
  const list = rawEvents ?? [];
  if (!Array.isArray(list)) throw invalid(rpcName, "events is not a list");

  if (request.cursor !== undefined) {
    if (compareCursors(cursor, request.cursor) < 0) throw invalid(rpcName, "cursor moved backwards");
  } else if (request.startLedger !== undefined && position.nextLedger < request.startLedger) {
    throw invalid(rpcName, "cursor is before the start ledger");
  }

  // Events at or before the request cursor, and exact repeats, were delivered before: they are
  // dropped (and counted), never treated as new. Anything else out of chain order is an error.
  const events: RawChainEvent[] = [];
  let duplicatesDropped = 0;
  let previous: string | undefined;
  for (const raw of list) {
    const event = storedEvent(raw);
    if (typeof event === "string") throw invalid(rpcName, event);
    if (compareCursors(event.eventId, cursor) > 0) throw invalid(rpcName, "an event is after the returned cursor");
    if (request.startLedger !== undefined && event.ledger < request.startLedger) {
      throw invalid(rpcName, "an event is before the start ledger");
    }
    if (request.cursor !== undefined && compareCursors(event.eventId, request.cursor) <= 0) {
      duplicatesDropped++;
      continue;
    }
    if (previous !== undefined) {
      const order = compareCursors(event.eventId, previous);
      if (order === 0) {
        duplicatesDropped++;
        continue;
      }
      if (order < 0) throw invalid(rpcName, "events are not in chain order");
    }
    events.push(event);
    previous = event.eventId;
  }
  // Checked on the new events: a node that repeats earlier ones can exceed the limit in raw count.
  if (events.length > request.limit) throw invalid(rpcName, "more events than the limit");

  return {
    events,
    cursor,
    nextLedger: position.nextLedger,
    latestLedger,
    oldestLedger,
    caughtUp: position.nextLedger > latestLedger,
    duplicatesDropped,
    rpc: rpcName,
  };
}

export class RpcEventSource implements ChainSource {
  readonly network: string;
  readonly #endpoints: readonly RpcEndpoint[];
  readonly #retry: RetryOptions;

  constructor(network: string, endpoints: readonly RpcEndpoint[], retry: RetryOptions = {}) {
    if (endpoints.length === 0) throw new RangeError("at least one RPC endpoint is required");
    this.network = network;
    this.#endpoints = [...endpoints];
    this.#retry = retry;
  }

  // Attempt n goes to endpoint n mod count: the primary first, then each fallback in turn.
  #endpoint(attempt: number): RpcEndpoint {
    return this.#endpoints[attempt % this.#endpoints.length] as RpcEndpoint;
  }

  async health(): Promise<ChainHealth> {
    return withRetry(async (attempt) => {
      const { origin, client, guard } = this.#endpoint(attempt);
      await guard?.();
      let answer: unknown;
      try {
        answer = await client.getHealth();
      } catch (error) {
        throw classifyRpcError(error, { rpc: origin });
      }
      if (!isRecord(answer) || !isLedger(answer["latestLedger"]) || !isLedger(answer["oldestLedger"])) {
        throw new ChainSourceError("invalid_response", `${origin} sent an invalid getHealth answer`, { rpc: origin });
      }
      if (answer["status"] !== "healthy") {
        throw new ChainSourceError("unavailable", `${origin} reports it is not healthy`, { rpc: origin });
      }
      if (answer["oldestLedger"] > answer["latestLedger"]) {
        throw new ChainSourceError("invalid_response", `${origin} sent an invalid ledger range`, { rpc: origin });
      }
      return { latestLedger: answer["latestLedger"], oldestLedger: answer["oldestLedger"], rpc: origin };
    }, this.#retry);
  }

  async fetchEvents(request: FetchEventsRequest): Promise<EventPage> {
    const requestedLedger = checkRequest(request);
    const sdkRequest = {
      filters: request.filters.map((f) => ({
        ...(f.type === undefined ? {} : { type: f.type }),
        ...(f.contractIds === undefined ? {} : { contractIds: [...f.contractIds] }),
        ...(f.topics === undefined ? {} : { topics: f.topics.map((p) => [...p]) }),
      })),
      limit: request.limit,
      ...(request.cursor === undefined ? { startLedger: request.startLedger } : { cursor: request.cursor }),
    } as rpc.Api.GetEventsRequest;

    return withRetry(async (attempt) => {
      const { origin, client, guard } = this.#endpoint(attempt);
      await guard?.();
      let answer: unknown;
      try {
        answer = await client._getEvents(sdkRequest);
      } catch (error) {
        throw classifyRpcError(error, { rpc: origin, requestedLedger });
      }
      return checkedPage(answer, request, origin);
    }, this.#retry);
  }
}

/** An RpcEventSource over the network's configured RPC URLs (primary first). */
export function createRpcEventSource(
  config: NetworkConfig,
  options: { readonly timeoutMs?: number; readonly retry?: RetryOptions } = {},
): RpcEventSource {
  const endpoints = config.rpcUrls.map((url) => {
    const origin = rpcOrigin(url);
    const client = createRpcClient(config, url, options.timeoutMs);
    return { origin, client, guard: networkGuard(config, client, origin) };
  });
  return new RpcEventSource(config.id, endpoints, options.retry);
}
