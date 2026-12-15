/**
 * Stable machine-readable error codes raised by domain code. The API maps each code to an HTTP
 * status and an RFC 9457 problem document in one place (packages/schemas, docs/api/api-guidelines.md
 * §7). Clients branch on `code`, never on the message, so codes are never renamed.
 */
export const DOMAIN_ERROR_CODES = [
  /** Input does not meet the documented format (an ID, an amount, a field). */
  "validation_failed",
  /** A TypeID is malformed or has the wrong prefix for where it is used. */
  "invalid_id",
  /** An amount is malformed, out of range, or would need rounding. */
  "invalid_amount",
  /** The resource does not exist, or belongs to another tenant (never reveal which). */
  "resource_not_found",
  /** The request conflicts with the current state (duplicate, concurrent change). */
  "conflict",
  /** An internal rule that must always hold was broken: a bug, never the caller's fault. */
  "invariant_violation",
] as const;

export type DomainErrorCode = (typeof DOMAIN_ERROR_CODES)[number];

/** Extra, non-secret context for logs and problem documents (e.g. `{ field: "amount" }`). */
export type ErrorDetails = Readonly<Record<string, string | number | boolean | null>>;

export interface DomainErrorOptions {
  details?: ErrorDetails;
  cause?: unknown;
}

/**
 * The only error type domain code throws. Messages are written for developers and may be shown
 * to API clients, so they must never contain secrets or another tenant's data.
 */
export class DomainError extends Error {
  override readonly name = "DomainError";
  readonly code: DomainErrorCode;
  readonly details: ErrorDetails;

  constructor(code: DomainErrorCode, message: string, options: DomainErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.code = code;
    this.details = options.details ?? {};
  }
}

export function isDomainError(value: unknown, code?: DomainErrorCode): value is DomainError {
  return value instanceof DomainError && (code === undefined || value.code === code);
}
