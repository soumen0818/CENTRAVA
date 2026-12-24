// Errors from a chain source, classified so the indexer knows what to do (indexer-and-processing.md
// §7): retry transient problems, halt the stream on fatal ones, never skip.
//
// Messages name an RPC by its origin only: providers put API keys in URL paths and query strings,
// and the SDK's own HTTP errors carry the full request config, so they are never kept as `cause`.

export type ChainSourceErrorKind =
  /** The ledgers we need are older than the RPC keeps: events may be lost. Fatal: halt, never skip. */
  | "retention_gap"
  /** The RPC has not reached the ledger we asked for yet (a lagging node). Retry, or use another. */
  | "ahead_of_node"
  /** Timeout, connection failure, HTTP 408/429/5xx, or an RPC-side internal error. Retry. */
  | "unavailable"
  /** The RPC answered with something that breaks its contract (shape, order, cursor). Retry elsewhere. */
  | "invalid_response"
  /** The RPC refused the request as invalid, or it was invalid before sending: a bug. Do not retry. */
  | "invalid_request"
  /** A read-only contract call ran and the contract refused, e.g. the token is not deployed. Do not retry. */
  | "simulation_failed"
  /** HTTP 401/403/404 and similar: wrong URL or credentials. Do not retry; fix the configuration. */
  | "rejected";

const RETRYABLE: ReadonlySet<ChainSourceErrorKind> = new Set(["ahead_of_node", "unavailable", "invalid_response"]);

export interface ChainSourceErrorDetails {
  /** Origin of the RPC that failed (`https://host`), when known. */
  readonly rpc?: string;
  /** For retention_gap / ahead_of_node: the ledger asked for and the RPC's range. */
  readonly requestedLedger?: number;
  readonly oldestLedger?: number;
  readonly latestLedger?: number;
  /** For HTTP 429 / 503 with Retry-After: how long the server asked us to wait. */
  readonly retryAfterMs?: number;
  /** For simulation_failed: the error code only, e.g. `Error(Contract, #6)`. */
  readonly hostError?: string;
}

export class ChainSourceError extends Error {
  override readonly name = "ChainSourceError";
  readonly kind: ChainSourceErrorKind;
  readonly retryable: boolean;
  readonly details: ChainSourceErrorDetails;

  constructor(kind: ChainSourceErrorKind, message: string, details: ChainSourceErrorDetails = {}) {
    super(message);
    this.kind = kind;
    this.retryable = RETRYABLE.has(kind);
    this.details = details;
  }
}

export function isChainSourceError(value: unknown, kind?: ChainSourceErrorKind): value is ChainSourceError {
  return value instanceof ChainSourceError && (kind === undefined || value.kind === kind);
}

// JSON-RPC error codes (JSON-RPC 2.0 and stellar-rpc).
const INVALID_REQUEST = -32600;
const INVALID_PARAMS = -32602;
const METHOD_NOT_FOUND = -32601;
// What stellar-rpc says when a start ledger or cursor is outside its retention window (V43).
const RANGE_PATTERN = /ledger range: (\d+) - (\d+)/;
const MAX_RETRY_AFTER_MS = 30_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function retryAfterMs(headers: unknown): number | undefined {
  const raw =
    isRecord(headers) && typeof headers["get"] === "function"
      ? (headers as { get(name: string): string | null }).get("retry-after")
      : null;
  if (raw === null || raw === undefined) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
  const date = Date.parse(raw);
  return Number.isNaN(date) ? undefined : Math.min(Math.max(date - Date.now(), 0), MAX_RETRY_AFTER_MS);
}

/**
 * Turns whatever the SDK threw into a ChainSourceError. `requestedLedger` is the first ledger the
 * request needed; it tells a retention gap (too old) from a lagging node (too new).
 */
export function classifyRpcError(error: unknown, context: { rpc: string; requestedLedger?: number }): ChainSourceError {
  if (error instanceof ChainSourceError) return error;
  const rpc = context.rpc;

  // JSON-RPC error object, thrown as-is by the SDK.
  if (isRecord(error) && typeof error["code"] === "number" && !(error instanceof Error)) {
    const code = error["code"];
    const message = typeof error["message"] === "string" ? error["message"] : "";
    const range = RANGE_PATTERN.exec(message);
    if (code === INVALID_REQUEST && range?.[1] !== undefined && range[2] !== undefined) {
      const oldestLedger = Number(range[1]);
      const latestLedger = Number(range[2]);
      const requestedLedger = context.requestedLedger;
      const details = {
        rpc,
        oldestLedger,
        latestLedger,
        ...(requestedLedger === undefined ? {} : { requestedLedger }),
      };
      if (requestedLedger !== undefined && requestedLedger > latestLedger) {
        return new ChainSourceError("ahead_of_node", `${rpc} has not reached the requested ledger yet`, details);
      }
      return new ChainSourceError("retention_gap", `${rpc} no longer keeps the requested ledgers`, details);
    }
    if (code === INVALID_REQUEST || code === INVALID_PARAMS || code === METHOD_NOT_FOUND) {
      return new ChainSourceError("invalid_request", `${rpc} refused the request (JSON-RPC ${code})`, { rpc });
    }
    // -32603 internal error and implementation-defined server errors (-32000 to -32099).
    return new ChainSourceError("unavailable", `${rpc} returned a server error (JSON-RPC ${code})`, { rpc });
  }

  // HTTP error from the SDK's client: Error with response.status (never keep it: it holds the URL).
  if (error instanceof Error && isRecord((error as { response?: unknown }).response)) {
    const response = (error as unknown as { response: Record<string, unknown> }).response;
    const status = typeof response["status"] === "number" ? response["status"] : 0;
    if (status === 408 || status === 425 || status === 429 || status >= 500) {
      const wait = retryAfterMs(response["headers"]);
      return new ChainSourceError("unavailable", `${rpc} answered HTTP ${status}`, {
        rpc,
        ...(wait === undefined ? {} : { retryAfterMs: wait }),
      });
    }
    return new ChainSourceError("rejected", `${rpc} answered HTTP ${status}`, { rpc });
  }

  // Timeouts, refused connections, DNS failures, aborted requests.
  return new ChainSourceError("unavailable", `${rpc} could not be reached`, { rpc });
}
