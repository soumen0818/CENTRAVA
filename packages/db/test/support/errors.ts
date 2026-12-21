import { expect } from "vitest";

// PostgreSQL error codes (SQLSTATE).
export const UNIQUE = "23505";
export const FOREIGN_KEY = "23503";
export const CHECK = "23514";
export const DENIED = "42501";

/**
 * Asserts the PostgreSQL error behind a failed Drizzle query. Drizzle wraps it in an error whose
 * message contains the SQL and its parameters, so we look at `cause` (the pg error) instead.
 */
export async function expectPgError(promise: Promise<unknown>, code: string, message: RegExp): Promise<void> {
  let error: unknown;
  try {
    await promise;
  } catch (caught) {
    error = caught;
  }
  const cause = (error as { cause?: { code?: string; message?: string } } | undefined)?.cause;
  expect(cause?.code).toBe(code);
  expect(cause?.message).toMatch(message);
}
