/**
 * A value or an error, for expected failures that callers must handle (for example "this event
 * does not belong to us"). Unexpected failures and bugs still throw a DomainError.
 */
export type Result<T, E = Error> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}
