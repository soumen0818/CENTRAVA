// Every error the SDK throws for a request is a CentravaError. Mistakes in the calling code (a missing
// ID, an undefined filter) are TypeErrors: fix them, do not catch them.
import type { Problem } from "./generated/types.gen.js";

export class CentravaError extends Error {
  override name = "CentravaError";
}

/** No usable answer: the network failed, or the server is not a Centrava API. It may have done the work. */
export class ConnectionError extends CentravaError {
  override name = "ConnectionError";
}

/** No answer within `timeoutMs`. The server may still have done the work. */
export class TimeoutError extends ConnectionError {
  override name = "TimeoutError";
}

/** Known codes are suggested by the editor; the API may add new ones. */
export type ErrorCode = Problem["code"] | (string & {});

/** The API refused the request. Branch on `code`, never on the message. */
export class ApiError extends CentravaError {
  override name = "ApiError";
  readonly status: number;
  /** Null when the answer did not come from Centrava (a proxy's error page, for example). */
  readonly code: ErrorCode | null;
  /** Quote it when you report a problem. */
  readonly requestId: string | null;
  /** The whole RFC 9457 problem document. */
  readonly problem: Problem | null;
  /** Seconds the server asks to wait before trying again. */
  readonly retryAfterSeconds: number | null;

  constructor(response: Response, body: unknown) {
    const problem = isProblem(body) ? body : null;
    const requestId = response.headers.get("centrava-request-id") ?? problem?.request_id ?? null;
    super(describe(response.status, problem, requestId));
    this.status = response.status;
    this.code = problem?.code ?? null;
    this.requestId = requestId;
    this.problem = problem;
    this.retryAfterSeconds = parseRetryAfter(response.headers.get("retry-after"));
  }
}

/** 400 and 422: something in the request is wrong. `problem.errors` lists the fields. */
export class InvalidRequestError extends ApiError {
  override name = "InvalidRequestError";
}
/** 401: the API key is wrong, revoked or expired. */
export class AuthenticationError extends ApiError {
  override name = "AuthenticationError";
}
/** 403: the API key lacks a permission, or the environment is not enabled. */
export class PermissionError extends ApiError {
  override name = "PermissionError";
}
/** 404: it does not exist, or belongs to another organization or environment. */
export class NotFoundError extends ApiError {
  override name = "NotFoundError";
}
/** 409: the request does not fit the current state. */
export class ConflictError extends ApiError {
  override name = "ConflictError";
}
/** 429, after the SDK's own retries. */
export class RateLimitError extends ApiError {
  override name = "RateLimitError";
}

const BY_STATUS: Readonly<Record<number, typeof ApiError>> = {
  400: InvalidRequestError,
  401: AuthenticationError,
  403: PermissionError,
  404: NotFoundError,
  409: ConflictError,
  422: InvalidRequestError,
  429: RateLimitError,
};

export function apiError(response: Response, body: unknown): ApiError {
  return new (BY_STATUS[response.status] ?? ApiError)(response, body);
}

function isProblem(body: unknown): body is Problem {
  return (
    typeof body === "object" &&
    body !== null &&
    typeof (body as Partial<Problem>).code === "string" &&
    typeof (body as Partial<Problem>).detail === "string"
  );
}

/** The API never echoes rejected values, so its messages are safe to log. A foreign body is not included. */
function describe(status: number, problem: Problem | null, requestId: string | null): string {
  const reference = requestId === null ? "" : `, request ${requestId}`;
  if (problem === null) {
    const redirect = status >= 300 && status < 400 ? "; is baseUrl the API's own address?" : "";
    return `HTTP ${status} without a Centrava error document${redirect}${reference === "" ? "" : ` (${reference.slice(2)})`}`;
  }
  const fields = (problem.errors ?? []).map(({ field, message }) => ` ${field}: ${message}.`).join("");
  return `${problem.detail}${fields} (${problem.code}${reference})`;
}

/** Seconds, or an HTTP date (RFC 9110 §10.2.3). */
function parseRetryAfter(value: string | null): number | null {
  if (value === null) return null;
  if (/^\d{1,9}$/.test(value)) return Number(value);
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

export type WebhookVerificationFailure =
  | "missing_headers"
  | "invalid_timestamp"
  | "timestamp_too_old"
  | "timestamp_too_new"
  | "no_matching_signature"
  | "invalid_payload";

/** The request is not a genuine, recent webhook from Centrava. Answer 400 and do nothing else. */
export class WebhookVerificationError extends CentravaError {
  override name = "WebhookVerificationError";
  readonly reason: WebhookVerificationFailure;

  constructor(reason: WebhookVerificationFailure) {
    super(`Webhook verification failed: ${reason.replaceAll("_", " ")}.`);
    this.reason = reason;
  }
}
