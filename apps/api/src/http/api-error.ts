import type { ErrorCode, FieldError } from "@centrava/schemas";

export interface ApiErrorOptions {
  /** Individual fields that failed (validation errors). */
  errors?: readonly FieldError[];
  /** Extra response headers, e.g. `Retry-After` for `rate_limited`. */
  headers?: Readonly<Record<string, string>>;
  cause?: unknown;
}

/**
 * An error the API sends to the client as a problem document. `detail` is shown to the client, so
 * it must never contain secrets, SQL, or another tenant's data.
 */
export class ApiError extends Error {
  override readonly name = "ApiError";
  readonly errors: readonly FieldError[] | undefined;
  readonly headers: Readonly<Record<string, string>>;

  constructor(
    readonly code: ErrorCode,
    readonly detail: string,
    options: ApiErrorOptions = {},
  ) {
    super(detail, options.cause === undefined ? undefined : { cause: options.cause });
    this.errors = options.errors;
    this.headers = options.headers ?? {};
  }
}
