// Sends one operation of the generated client: timeout, retries, idempotency key, typed errors.
//
// A lost answer does not say whether the server did the work. So a request is repeated only when
// repeating cannot do the work twice: reads, changes that set a value, and POSTs with an idempotency
// key (the same one each time). The few POSTs that take no key are repeated only after a 429, which the
// API sends before it does anything.
import { ApiError, apiError, CentravaError, ConnectionError, TimeoutError } from "./errors.js";
import type { Client } from "./generated/client/index.js";

export interface RequestOptions {
  /** Cancels the request and its retries. */
  signal?: AbortSignal | undefined;
  /** For each attempt. Default: the client's (30 seconds). */
  timeoutMs?: number | undefined;
  /** Default: the client's (2). 0 turns retries off. */
  maxRetries?: number | undefined;
}

export interface WriteOptions extends RequestOptions {
  /**
   * Repeating a request with the same key returns the first answer instead of doing it again, for 24
   * hours. Default: a new random key per call. Pass your own (stored with your record) to also be safe
   * when your process crashes and calls again.
   */
  idempotencyKey?: string | undefined;
}

export interface ResponseInfo {
  readonly status: number;
  /** Quote it when you report a problem. */
  readonly requestId: string | null;
  /** True when this is the stored answer to an earlier request with the same idempotency key. */
  readonly idempotentReplayed: boolean;
  readonly headers: Headers;
}

/** `lastResponse` is not enumerable, so it does not show up in logs, JSON or comparisons. */
export type WithResponse<T> = T & { readonly lastResponse: ResponseInfo };

/** What the generated functions resolve to. */
interface OperationResult<T> {
  data?: T | undefined;
  error?: unknown;
  response?: Response;
}

interface Call {
  client: Client;
  signal: AbortSignal;
}
type KeyedCall = Call & { headers: { "Idempotency-Key": string } };

export interface TransportDefaults {
  timeoutMs: number;
  maxRetries: number;
}

const BASE_DELAY_MS = 500;
const MAX_DELAY_MS = 8_000;
/** Asked to wait longer than this, the SDK gives up at once and leaves the decision to the caller. */
const MAX_RETRY_AFTER_SECONDS = 60;
/** The longest delay setTimeout can hold; a longer one would fire at once. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

export class Transport {
  readonly #client: Client;
  readonly #defaults: TransportDefaults;

  constructor(client: Client, defaults: TransportDefaults) {
    checkTimeout(defaults.timeoutMs);
    checkRetries(defaults.maxRetries);
    this.#client = client;
    this.#defaults = defaults;
  }

  /** Reads, and changes that end the same however often they are sent. */
  repeatable<T extends object>(
    operation: (call: Call) => Promise<OperationResult<T>>,
    options: RequestOptions = {},
  ): Promise<WithResponse<T>> {
    return this.#send(operation, options, true);
  }

  /** A POST that takes an idempotency key: every attempt sends the same one. */
  async keyed<T extends object>(
    operation: (call: KeyedCall) => Promise<OperationResult<T>>,
    options: WriteOptions = {},
  ): Promise<WithResponse<T>> {
    const headers = { "Idempotency-Key": `"${checkKey(options.idempotencyKey ?? crypto.randomUUID())}"` };
    return this.#send((call) => operation({ ...call, headers }), options, true);
  }

  /** A POST that takes no idempotency key: its answer holds a secret the API never stores, or each call counts. */
  once<T extends object>(
    operation: (call: Call) => Promise<OperationResult<T>>,
    options: RequestOptions = {},
  ): Promise<WithResponse<T>> {
    return this.#send(operation, options, false);
  }

  async #send<T extends object>(
    operation: (call: Call) => Promise<OperationResult<T>>,
    options: RequestOptions,
    repeatable: boolean,
  ): Promise<WithResponse<T>> {
    const maxRetries = checkRetries(options.maxRetries ?? this.#defaults.maxRetries);
    const timeoutMs = checkTimeout(options.timeoutMs ?? this.#defaults.timeoutMs);
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.#attempt(operation, options.signal, timeoutMs);
      } catch (error) {
        const delay = attempt < maxRetries ? retryDelay(error, attempt, repeatable) : null;
        if (delay === null) throw error;
        await sleep(delay, options.signal);
      }
    }
  }

  async #attempt<T extends object>(
    operation: (call: Call) => Promise<OperationResult<T>>,
    signal: AbortSignal | undefined,
    timeoutMs: number,
  ): Promise<WithResponse<T>> {
    signal?.throwIfAborted();
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), timeoutMs);
    let result: OperationResult<T>;
    try {
      // The generated client reads the whole body before it resolves, so the timeout covers that too.
      result = await operation({
        client: this.#client,
        signal: signal === undefined ? timeout.signal : AbortSignal.any([signal, timeout.signal]),
      });
    } finally {
      clearTimeout(timer);
    }
    const { data, error, response } = result;
    if (response?.ok && isResource(data)) return withResponse(data, response);
    signal?.throwIfAborted();
    if (timeout.signal.aborted) throw new TimeoutError(`No answer within ${timeoutMs} ms.`, { cause: error });
    if (response !== undefined && !response.ok) throw apiError(response, error);
    if (response !== undefined) {
      // No cause: a JSON parser's message quotes the body, which may hold a new secret.
      throw new ConnectionError("The answer is incomplete or not from a Centrava API. Check baseUrl.");
    }
    throw new ConnectionError("Could not reach the Centrava API.", { cause: error });
  }
}

/** Every object of the API names its type in `object`. */
const isResource = <T extends object>(data: T | undefined): data is T =>
  typeof data === "object" && data !== null && typeof (data as { object?: unknown }).object === "string";

function withResponse<T extends object>(data: T, response: Response): WithResponse<T> {
  const lastResponse: ResponseInfo = {
    status: response.status,
    requestId: response.headers.get("centrava-request-id"),
    idempotentReplayed: response.headers.get("idempotent-replayed") === "true",
    headers: response.headers,
  };
  return Object.defineProperty(data, "lastResponse", {
    value: lastResponse,
    enumerable: false,
  }) as WithResponse<T>;
}

/** How long to wait before trying again, or null to give up. */
function retryDelay(error: unknown, attempt: number, repeatable: boolean): number | null {
  if (!(error instanceof CentravaError)) return null; // cancelled, or a mistake in the calling code
  // Half fixed, half random, so that many clients do not come back at the same moment.
  const backoff = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** attempt) * (0.5 + Math.random() / 2);
  if (!(error instanceof ApiError)) return repeatable ? backoff : null;
  const notDone = error.status === 429 || error.code === "idempotency_request_in_progress";
  const unknown = error.status === 408 || error.status >= 500;
  if (!notDone && !(unknown && repeatable)) return null;
  if (error.retryAfterSeconds === null) return backoff;
  return error.retryAfterSeconds > MAX_RETRY_AFTER_SECONDS ? null : error.retryAfterSeconds * 1000 + backoff;
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const cancel = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    signal?.addEventListener("abort", cancel, { once: true });
  });
}

function checkKey(key: string): string {
  // The header is a quoted string (RFC 8941), so quotes and backslashes are left out.
  if (typeof key !== "string" || !/^[\x20\x21\x23-\x5b\x5d-\x7e]{1,255}$/.test(key)) {
    throw new TypeError("idempotencyKey must be 1 to 255 printable ASCII characters without quotes or backslashes");
  }
  return key;
}

function checkRetries(value: number): number {
  if (!Number.isInteger(value) || value < 0) throw new TypeError("maxRetries must be 0 or a positive whole number");
  return value;
}

function checkTimeout(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > MAX_TIMEOUT_MS) {
    throw new TypeError(`timeoutMs must be a whole number from 1 to ${MAX_TIMEOUT_MS}`);
  }
  return value;
}
