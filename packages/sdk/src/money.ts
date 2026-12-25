// Exact money. The API's amounts are strings of whole raw units ("1250000000"); `decimals` of the
// asset says where the point goes. String and bigint arithmetic only: never a JavaScript number, and
// never any rounding. A value that would need rounding is refused.

/** Stellar token amounts are 128-bit signed integers. */
const MIN = -(2n ** 127n);
const MAX = 2n ** 127n - 1n;
const MAX_DECIMALS = 38;
// Checked before parsing, so a huge string cannot make BigInt do unbounded work.
const MAX_LENGTH = 41;
const RAW = /^-?(0|[1-9][0-9]*)$/;
const DISPLAY = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?$/;

function checkDecimals(decimals: number): void {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > MAX_DECIMALS) {
    throw new RangeError(`decimals must be a whole number from 0 to ${MAX_DECIMALS}`);
  }
}

function checkRange(value: bigint): bigint {
  if (value < MIN || value > MAX) throw new RangeError("the amount does not fit in 128 bits");
  return value;
}

/** Raw units for people: `formatAmount("1250000000", 7)` is `"125"`. Drops trailing zeros. */
export function formatAmount(raw: string | bigint, decimals: number): string {
  checkDecimals(decimals);
  if (typeof raw !== "bigint" && (typeof raw !== "string" || raw.length > MAX_LENGTH || !RAW.test(raw))) {
    throw new TypeError('a raw amount is a string of whole units, for example "1250000000"');
  }
  const value = checkRange(BigInt(raw));
  const digits = (value < 0n ? -value : value).toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, "");
  return `${value < 0n ? "-" : ""}${whole}${fraction === "" ? "" : `.${fraction}`}`;
}

/** The opposite: `parseAmount("125", 7)` is `"1250000000"`. Refuses more decimals than the asset has. */
export function parseAmount(display: string, decimals: number): string {
  checkDecimals(decimals);
  const match = typeof display === "string" && display.length <= MAX_LENGTH ? DISPLAY.exec(display) : null;
  if (match === null) throw new TypeError('an amount is a plain decimal string, for example "12.5"');
  const [, sign = "", whole = "0", fraction = ""] = match;
  if (fraction.length > decimals) throw new RangeError(`the amount has more than ${decimals} decimals`);
  const units = BigInt(whole + fraction.padEnd(decimals, "0"));
  return checkRange(sign === "-" ? -units : units).toString();
}
