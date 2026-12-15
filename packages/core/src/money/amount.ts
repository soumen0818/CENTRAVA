// Token amounts (ADR-0012). Stellar token amounts are i128 integers of "raw units"; an asset's
// `decimals` only says where to put the decimal point for people. Amounts are therefore `bigint`
// everywhere, `NUMERIC(39,0)` in Postgres and decimal strings in JSON. Formatting and parsing are
// exact string operations: no floating point, and never any rounding. A value that would need
// rounding is rejected instead.
import { DomainError } from "../errors/domain-error.js";

/** Smallest and largest i128 values (SEP-41 / Stellar Asset Contract amounts are i128). */
export const I128_MIN = -(2n ** 127n);
export const I128_MAX = 2n ** 127n - 1n;

/** i128 has at most 39 digits, so more than 38 decimals can never be meaningful. */
export const MAX_DECIMALS = 38;

// Longest valid input: sign + 39 digits (+ "." for display amounts). Checked before any parsing so
// a huge string cannot make BigInt do unbounded work.
const MAX_RAW_LENGTH = 40;
const MAX_DISPLAY_LENGTH = 41;
const RAW_PATTERN = /^-?(0|[1-9][0-9]*)$/;
const DISPLAY_PATTERN = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?$/;

declare const rawAmountBrand: unique symbol;

/** An integer amount of raw token units within the i128 range. */
export type RawAmount = bigint & { readonly [rawAmountBrand]: true };

/** Checks the i128 range and brands the value. */
export function rawAmount(value: bigint): RawAmount {
  if (value < I128_MIN || value > I128_MAX) {
    throw new DomainError("invalid_amount", "amount is outside the i128 range");
  }
  return value as RawAmount;
}

/** Parses a raw amount from its canonical decimal string (as stored in JSON), e.g. `"-1050"`. */
export function parseRawAmount(value: string): RawAmount {
  if (value.length > MAX_RAW_LENGTH || !RAW_PATTERN.test(value) || value === "-0") {
    throw new DomainError("invalid_amount", "amount must be an integer in canonical decimal form", {
      details: { expected: "integer string, e.g. 1050" },
    });
  }
  return rawAmount(BigInt(value));
}

/** The canonical decimal string of a raw amount, as used in JSON. */
export function rawAmountToString(value: RawAmount): string {
  return value.toString();
}

function assertDecimals(decimals: number): void {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > MAX_DECIMALS) {
    throw new DomainError("invalid_amount", `decimals must be an integer from 0 to ${MAX_DECIMALS}`);
  }
}

/**
 * Formats raw units for people: `formatAmount(10_500_000n, 7)` → `"1.05"`. Trailing zeros of the
 * fraction are dropped; the result parses back to the same raw amount with `parseAmount`.
 */
export function formatAmount(value: RawAmount, decimals: number): string {
  assertDecimals(decimals);
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString();
  if (decimals === 0) return negative ? `-${digits}` : digits;
  const padded = digits.padStart(decimals + 1, "0");
  const whole = padded.slice(0, -decimals);
  const fraction = padded.slice(-decimals).replace(/0+$/, "");
  const text = fraction === "" ? whole : `${whole}.${fraction}`;
  return negative ? `-${text}` : text;
}

/**
 * Parses a human amount into raw units: `parseAmount("1.05", 7)` → `10_500_000n`. Rejects
 * anything that is not a plain decimal number, or that has more fraction digits than the asset
 * supports (that would need rounding).
 */
export function parseAmount(value: string, decimals: number): RawAmount {
  assertDecimals(decimals);
  const match = value.length <= MAX_DISPLAY_LENGTH ? DISPLAY_PATTERN.exec(value) : null;
  if (match === null) {
    throw new DomainError("invalid_amount", "amount must be a plain decimal number, e.g. 12.5", {
      details: { expected: "decimal string, e.g. 12.5" },
    });
  }
  const [, sign = "", whole = "0", fraction = ""] = match;
  if (fraction.length > decimals) {
    throw new DomainError("invalid_amount", `amount has more than ${decimals} decimal places`, {
      details: { decimals },
    });
  }
  const units = BigInt(whole + fraction.padEnd(decimals, "0"));
  return rawAmount(sign === "-" ? -units : units);
}
