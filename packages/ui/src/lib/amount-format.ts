/**
 * Money for people (design-system §7). Amounts arrive as decimal strings of raw integer units
 * (`"1250000000"` with 7 decimals = 125 USDC) and are formatted with integer string arithmetic
 * only: no floats, no rounding (CLAUDE.md money rule). Parsing and trimming come from
 * @centrava/core so the dashboard and the API agree on every digit.
 */
import { formatAmount, parseRawAmount } from "@centrava/core";

export interface AmountParts {
  readonly negative: boolean;
  /** Whole part with thousands separators: `1,250,000`. */
  readonly whole: string;
  /** Fraction digits shown (may be empty when trimmed). */
  readonly fraction: string;
  /** Full precision without separators, as the API would parse it: `-1250000.0000000`. */
  readonly exact: string;
  /** The raw integer units as given (normalised): `-12500000000000`. */
  readonly raw: string;
}

function group(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * `trim: false` keeps every decimal the asset has (`125.0000000`, detail views); `trim: true`
 * drops trailing zeros only (`125`, lists). Significant digits are never removed.
 */
export function amountParts(raw: string, decimals: number, options: { trim: boolean }): AmountParts {
  const value = parseRawAmount(raw);
  const negative = value < 0n;
  const trimmed = formatAmount(value, decimals).replace(/^-/, "");
  const [whole = "0", trimmedFraction = ""] = trimmed.split(".");
  const fullFraction = trimmedFraction.padEnd(decimals, "0");
  const fraction = options.trim ? trimmedFraction : fullFraction;
  const exactUnsigned = decimals === 0 ? whole : `${whole}.${fullFraction}`;
  return {
    negative,
    whole: group(whole),
    fraction,
    exact: negative ? `-${exactUnsigned}` : exactUnsigned,
    raw: value.toString(),
  };
}

/** Plain text for the parts, with a real minus sign (U+2212): `−1,250,000.5`. */
export function amountText(parts: AmountParts): string {
  const number = parts.fraction === "" ? parts.whole : `${parts.whole}.${parts.fraction}`;
  return parts.negative ? `\u2212${number}` : number;
}
