// A programmable in-memory Stellar RPC for tests (plan P3-T06), exported as
// `@centrava/stellar/testing`. Never use it outside tests.
//
// `FakeChain` answers `getHealth`, raw `getEvents` and a simulated token `balance()` the way stellar-rpc does (verification log
// V43): retention window, at most 10,000 ledgers scanned per request, cursors as event IDs or
// end-of-ledger markers, and the same JSON-RPC errors. `FakeChainSource` is the real
// `RpcEventSource` running on top of it, so tests exercise the production checks and retries;
// `FakeBalanceReader` is the real `RpcBalanceReader`.
//
// Reliability scenarios: ledgers closing, retention moving past a cursor (gap), a testnet reset,
// an outage, transient failures (timeout, HTTP 429/503, JSON-RPC internal error), latency, a node lagging
// behind, a page that repeats earlier events, and events a node silently leaves out.
import { createHash } from "node:crypto";
import { Address, nativeToScVal, type rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { endOfLedgerCursor, parseCursor } from "../chain/cursor.js";
import { type EventFilter, eventMatchesFilter } from "../chain/filters.js";
import type { RetryOptions } from "../chain/retry.js";
import { RpcBalanceReader, type SimulationRpcClient } from "../chain/rpc-balance-reader.js";
import { RpcEventSource } from "../chain/rpc-event-source.js";
import { decodeEvent } from "../events/decode-event.js";
import type { RawChainEvent } from "../events/decoded-event.js";
import { STELLAR_PASSPHRASES } from "../network.js";

/** stellar-rpc defaults (V43): retention 120,960 ledgers (~7 days), 10,000 ledgers per request. */
export const FAKE_RETENTION_LEDGERS = 120_960;
export const FAKE_SCAN_WINDOW_LEDGERS = 10_000;
const DEFAULT_LIMIT = 100;
const GENESIS_MS = Date.UTC(2026, 0, 1);
const LEDGER_MS = 5_000;

export type FakeFailure =
  | "timeout" // the SDK's timeout error
  | "connection_refused"
  | "http_429" // with Retry-After: 1
  | "http_503"
  | "http_401"
  | "rpc_internal_error"; // JSON-RPC -32603

export interface FakeChainOptions {
  readonly latestLedger?: number;
  readonly oldestLedger?: number;
  readonly retentionLedgers?: number;
  readonly scanWindowLedgers?: number;
  /** Latency added to every call, through `sleep`. */
  readonly delayMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

interface JsonRpcError {
  code: number;
  message: string;
  data?: string;
}

function rangeError(oldest: number, latest: number): JsonRpcError {
  return { code: -32600, message: `startLedger must be within the ledger range: ${oldest} - ${latest}` };
}

function sdkFailure(kind: FakeFailure): unknown {
  const httpError = (status: number, headers: Record<string, string> = {}) =>
    Object.assign(new Error(`Request failed with status code ${status}`), {
      response: {
        status,
        statusText: "",
        headers: new Headers(headers),
        data: "",
        config: { url: "fake://chain/secret" },
      },
    });
  switch (kind) {
    case "timeout":
      return new Error("timeout of 10000ms exceeded");
    case "connection_refused":
      return new TypeError("fetch failed");
    case "http_429":
      return httpError(429, { "retry-after": "1" });
    case "http_503":
      return httpError(503);
    case "http_401":
      return httpError(401);
    case "rpc_internal_error":
      return { code: -32603, message: "internal error" };
  }
}

/** The ledger close time the fake reports: 5 s per ledger from 2026-01-01. */
export function fakeLedgerCloseTime(ledger: number): string {
  return new Date(GENESIS_MS + ledger * LEDGER_MS).toISOString().replace(".000Z", "Z");
}

export class FakeChain {
  latestLedger: number;
  oldestLedger: number;
  retentionLedgers: number;
  scanWindowLedgers: number;
  delayMs: number;
  /** Every call, in order, for assertions. */
  readonly calls: { method: "getHealth" | "getEvents" | "simulateTransaction"; request?: rpc.Api.GetEventsRequest }[] =
    [];

  readonly #sleep: (ms: number) => Promise<void>;
  #events: RawChainEvent[] = [];
  #failures: FakeFailure[] = [];
  #down: FakeFailure | null = null;
  #hidden = new Set<string>();
  #lag = 0;
  #repeatPrevious = false;
  #previousAnswer: rpc.Api.RawEventResponse[] = [];

  constructor(options: FakeChainOptions = {}) {
    this.latestLedger = options.latestLedger ?? 1_000;
    this.retentionLedgers = options.retentionLedgers ?? FAKE_RETENTION_LEDGERS;
    this.oldestLedger = options.oldestLedger ?? Math.max(1, this.latestLedger - this.retentionLedgers + 1);
    this.scanWindowLedgers = options.scanWindowLedgers ?? FAKE_SCAN_WINDOW_LEDGERS;
    this.delayMs = options.delayMs ?? 0;
    this.#sleep = options.sleep ?? (async () => undefined);
  }

  /** Adds events (any order; an event ID that already exists is refused). Future ledgers stay hidden until closed. */
  addEvents(...events: RawChainEvent[]): this {
    const ids = new Set(this.#events.map((e) => e.eventId));
    for (const event of events) {
      if (ids.has(event.eventId)) throw new Error(`duplicate event ID ${event.eventId}`);
      ids.add(event.eventId);
    }
    this.#events = [...this.#events, ...events].sort((a, b) => (a.eventId < b.eventId ? -1 : 1));
    return this;
  }

  /** Closes `count` ledgers; retention drops the oldest ones as the real RPC does. */
  closeLedgers(count = 1): this {
    this.latestLedger += count;
    this.oldestLedger = Math.max(this.oldestLedger, this.latestLedger - this.retentionLedgers + 1);
    return this;
  }

  /** Retention jumps forward to `oldestLedger` (an operator shrank it, or the node was down too long). */
  pruneBefore(oldestLedger: number): this {
    this.oldestLedger = Math.max(this.oldestLedger, Math.min(oldestLedger, this.latestLedger));
    return this;
  }

  /** A testnet reset: every event is gone and ledgers start again from `latestLedger`. */
  resetNetwork(latestLedger = 10): this {
    this.#events = [];
    this.latestLedger = latestLedger;
    this.oldestLedger = 1;
    return this;
  }

  /** The next calls fail, one failure per call, in this order. */
  failNext(...failures: FakeFailure[]): this {
    this.#failures.push(...failures);
    return this;
  }

  /** An outage: every call fails like this until `goDown(null)`. Ledgers keep closing meanwhile. */
  goDown(failure: FakeFailure | null): this {
    this.#down = failure;
    return this;
  }

  /** The node answers as if it were `ledgers` behind the network. */
  lagBy(ledgers: number): this {
    this.#lag = ledgers;
    return this;
  }

  /** The next getEvents answer sends the previous answer's events again, before the new ones. */
  repeatPreviousEventsOnce(): this {
    this.#repeatPrevious = true;
    return this;
  }

  /** The node silently leaves these events out (only reconciliation can notice). */
  hideEvents(...eventIds: string[]): this {
    for (const id of eventIds) this.#hidden.add(id);
    return this;
  }

  async #before(): Promise<void> {
    if (this.delayMs > 0) await this.#sleep(this.delayMs);
    const failure = this.#down ?? this.#failures.shift();
    if (failure !== undefined) throw sdkFailure(failure);
  }

  get #visibleLatest(): number {
    return Math.max(this.oldestLedger, this.latestLedger - this.#lag);
  }

  async getHealth(): Promise<rpc.Api.GetHealthResponse> {
    this.calls.push({ method: "getHealth" });
    await this.#before();
    return {
      status: "healthy",
      latestLedger: this.#visibleLatest,
      oldestLedger: this.oldestLedger,
      ledgerRetentionWindow: this.retentionLedgers,
    };
  }

  /**
   * `balance(holder)` of a token: everything its events moved up to the latest ledger, the events
   * hidden from getEvents included, because they did happen.
   */
  async _simulateTransaction(
    transaction: Parameters<SimulationRpcClient["_simulateTransaction"]>[0],
  ): Promise<rpc.Api.RawSimulateTransactionResponse> {
    this.calls.push({ method: "simulateTransaction" });
    await this.#before();
    const operation = transaction.operations[0];
    if (operation?.type !== "invokeHostFunction" || operation.func.type !== "hostFunctionTypeInvokeContract") {
      throw new Error("FakeChain only simulates a contract call");
    }
    const call = operation.func.invokeContract;
    const token = Address.fromScAddress(call.contractAddress).toString();
    const holder = scValToNative(call.args[0] as xdr.ScVal) as string;
    let balance = 0n;
    for (const event of this.#events) {
      if (event.ledger > this.#visibleLatest || event.contractId !== token) continue;
      const decoded = decodeEvent(event);
      if (decoded.status !== "ok") continue;
      if (decoded.event.to === holder) balance += decoded.event.amount;
      if (decoded.event.from === holder) balance -= decoded.event.amount;
    }
    return {
      id: "1",
      latestLedger: this.#visibleLatest,
      results: [{ auth: [], xdr: nativeToScVal(balance, { type: "i128" }).toXdr("base64") }],
    };
  }

  async _getEvents(request: rpc.Api.GetEventsRequest): Promise<rpc.Api.RawGetEventsResponse> {
    this.calls.push({ method: "getEvents", request });
    await this.#before();
    const latest = this.#visibleLatest;
    const oldest = this.oldestLedger;
    const filters = (request.filters ?? []) as EventFilter[];
    if (filters.length > 5) throw { code: -32602, message: "maximum 5 filters per request" } satisfies JsonRpcError;
    const limit = request.limit ?? DEFAULT_LIMIT;
    if (limit > 10_000) throw { code: -32602, message: "limit must not exceed 10000" } satisfies JsonRpcError;

    let after: string | null = null; // return events with an ID greater than this
    let fromLedger: number;
    if (request.cursor !== undefined) {
      const position = parseCursor(request.cursor);
      if (position === null) {
        throw {
          code: -32602,
          message: "invalid parameters",
          data: `invalid event id ${request.cursor}`,
        } satisfies JsonRpcError;
      }
      if (position.ledger < oldest || position.nextLedger > latest + 1) throw rangeError(oldest, latest);
      after = request.cursor;
      fromLedger = position.nextLedger;
    } else {
      const start = request.startLedger;
      if (start === undefined || start < oldest || start > latest) throw rangeError(oldest, latest);
      fromLedger = start;
    }

    const endLedger = Math.min(latest, fromLedger + this.scanWindowLedgers - 1);
    const page: RawChainEvent[] = [];
    for (const event of this.#events) {
      if (event.ledger < fromLedger && after === null) continue;
      if (after !== null && event.eventId <= after) continue;
      if (event.ledger > endLedger) break;
      if (this.#hidden.has(event.eventId)) continue;
      if (filters.length > 0 && !filters.some((f) => eventMatchesFilter(event, f))) continue;
      page.push(event);
      if (page.length === limit) break;
    }
    const cursor =
      page.length === limit
        ? (page[page.length - 1] as RawChainEvent).eventId
        : endLedger >= fromLedger
          ? endOfLedgerCursor(endLedger)
          : (request.cursor ?? endOfLedgerCursor(Math.max(1, fromLedger - 1)));

    let events = page.map(toRpcEvent);
    if (this.#repeatPrevious) {
      events = [...this.#previousAnswer, ...events];
      this.#repeatPrevious = false;
    }
    this.#previousAnswer = page.map(toRpcEvent);
    return {
      events,
      cursor,
      latestLedger: latest,
      oldestLedger: oldest,
      latestLedgerCloseTime: String(Math.floor((GENESIS_MS + latest * LEDGER_MS) / 1000)),
      oldestLedgerCloseTime: String(Math.floor((GENESIS_MS + oldest * LEDGER_MS) / 1000)),
    };
  }
}

function toRpcEvent(event: RawChainEvent): rpc.Api.RawEventResponse {
  const toid = BigInt(event.eventId.slice(0, 19));
  return {
    id: event.eventId,
    type: event.type as rpc.Api.EventType,
    ledger: event.ledger,
    ledgerClosedAt: event.ledgerClosedAt,
    transactionIndex: Number((toid >> 12n) & 0xf_ffffn),
    operationIndex: event.operationIndex,
    txHash: event.txHash,
    contractId: event.contractId,
    topic: [...event.topicsXdr],
    value: event.valueXdr,
  };
}

/** The real RpcEventSource on a FakeChain; retries do not wait unless `retry.sleep` is given. */
export class FakeChainSource extends RpcEventSource {
  readonly chain: FakeChain;

  constructor(chain: FakeChain = new FakeChain(), options: { network?: string; retry?: RetryOptions } = {}) {
    super(options.network ?? "stellar:local", [{ origin: "fake://chain", client: chain }], {
      sleep: async () => undefined,
      ...options.retry,
    });
    this.chain = chain;
  }
}

/** The real RpcBalanceReader on a FakeChain; retries do not wait unless `retry.sleep` is given. */
export class FakeBalanceReader extends RpcBalanceReader {
  readonly chain: FakeChain;

  constructor(chain: FakeChain, options: { network?: string; retry?: RetryOptions } = {}) {
    super(
      { id: options.network ?? "stellar:local", passphrase: STELLAR_PASSPHRASES.local },
      [{ origin: "fake://chain", client: chain }],
      { sleep: async () => undefined, ...options.retry },
    );
    this.chain = chain;
  }
}

export interface FakeTransferOptions {
  readonly ledger: number;
  /** Position in the ledger; together with `op` and `index` it makes the event ID. Default 1. */
  readonly tx?: number;
  readonly op?: number;
  readonly index?: number;
  readonly contractId: string;
  readonly from: string;
  readonly to: string;
  readonly amount: bigint;
  /** u64 `to_muxed_id` (W/M address or MEMO_ID); omitted → plain i128 data. */
  readonly routingId?: bigint;
  /** SEP-11 asset topic; omitted for a plain SEP-41 token. */
  readonly sep11Asset?: string;
}

/** A CAP-67 `transfer` event with real XDR, ready for `FakeChain.addEvents`. */
export function fakeTransferEvent(options: FakeTransferOptions): RawChainEvent {
  const tx = options.tx ?? 1;
  const op = options.op ?? 0;
  const toid = (BigInt(options.ledger) << 32n) | (BigInt(tx) << 12n) | BigInt(op);
  const amount = nativeToScVal(options.amount, { type: "i128" });
  const value =
    options.routingId === undefined
      ? amount
      : xdr.ScVal.scvMap([
          new xdr.ScMapEntry({ key: nativeToScVal("amount", { type: "symbol" }), val: amount }),
          new xdr.ScMapEntry({
            key: nativeToScVal("to_muxed_id", { type: "symbol" }),
            val: nativeToScVal(options.routingId, { type: "u64" }),
          }),
        ]);
  const topics = [
    nativeToScVal("transfer", { type: "symbol" }),
    new Address(options.from).toScVal(),
    new Address(options.to).toScVal(),
    ...(options.sep11Asset === undefined ? [] : [nativeToScVal(options.sep11Asset, { type: "string" })]),
  ];
  return {
    eventId: `${toid.toString().padStart(19, "0")}-${String(options.index ?? 0).padStart(10, "0")}`,
    type: "contract",
    ledger: options.ledger,
    ledgerClosedAt: fakeLedgerCloseTime(options.ledger),
    // Deterministic stand-in: one hash per (ledger, transaction), like a real transaction hash.
    txHash: createHash("sha256").update(`fake-tx:${options.ledger}:${tx}`).digest("hex"),
    operationIndex: op,
    contractId: options.contractId,
    topicsXdr: topics.map((t) => t.toXdr("base64")),
    valueXdr: value.toXdr("base64"),
  };
}
