// The numbers behind the overview's chart. Money stays in integers: only a bar's height, in percent,
// becomes a floating-point number, and nobody reads an amount from that.
import { amountParts, amountText } from "@centrava/ui";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const PERIODS = {
  "24h": { label: "24 hours", interval: "hour", step: HOUR, bars: 24 },
  "7d": { label: "7 days", interval: "day", step: DAY, bars: 7 },
  "30d": { label: "30 days", interval: "day", step: DAY, bars: 30 },
} as const;
export type Period = keyof typeof PERIODS;

/**
 * The start of each bar: whole UTC hours or days, the last one still running. Totals and chart use the
 * same start, so they always agree.
 */
export function barStarts(period: Period, now: number): number[] {
  const { step, bars } = PERIODS[period];
  const last = Math.floor(now / step) * step;
  return Array.from({ length: bars }, (_, index) => last - (bars - 1 - index) * step);
}

export interface Bar {
  readonly start: number;
  readonly amount: bigint;
  readonly count: number;
}

export interface BarSource {
  readonly interval_start: string | null;
  readonly amount: string;
  readonly count: number;
}

/** One bar per interval: the API leaves out those without deposits. */
export function toBars(starts: readonly number[], totals: readonly BarSource[]): Bar[] {
  const found = new Map<number, { amount: bigint; count: number }>();
  for (const { interval_start, amount, count } of totals) {
    if (interval_start === null) continue;
    const start = Date.parse(interval_start);
    const sum = found.get(start) ?? { amount: 0n, count: 0 };
    found.set(start, { amount: sum.amount + BigInt(amount), count: sum.count + count });
  }
  return starts.map((start) => ({ start, ...(found.get(start) ?? { amount: 0n, count: 0 }) }));
}

/** The largest amount: Math.max cannot compare bigints. */
export function largest(bars: readonly Bar[]): bigint {
  let max = 0n;
  for (const { amount } of bars) if (amount > max) max = amount;
  return max;
}

/** Round axis values from zero up to the first one that covers `max`: 0, 200, 400, 600. */
export function axisTicks(max: bigint): bigint[] {
  if (max <= 0n) return [0n];
  const parts = 3n;
  const atLeast = (max + parts - 1n) / parts;
  const power = 10n ** BigInt(atLeast.toString().length - 1);
  const step = [1n, 2n, 5n, 10n].map((digit) => digit * power).find((value) => value >= atLeast) ?? atLeast;
  const ticks = [0n];
  while ((ticks.at(-1) as bigint) < max) ticks.push((ticks.at(-1) as bigint) + step);
  return ticks;
}

/** An axis value, shortened only where that loses nothing: they are 1, 2 or 5 and zeros. `20K`, `0.5`. */
export function axisLabel(value: bigint, decimals: number): string {
  const whole = value / 10n ** BigInt(decimals);
  for (const [size, unit] of [
    [1_000_000_000n, "B"],
    [1_000_000n, "M"],
    [1_000n, "K"],
  ] as const) {
    if (whole >= size * 10n && whole % size === 0n) return `${(whole / size).toLocaleString("en")}${unit}`;
  }
  return amountText(amountParts(value.toString(), decimals, { trim: true }));
}

/** Percent of the axis, to a tenth. A deposit too small to see still gets a sliver. */
export function barHeight(amount: bigint, top: bigint): number {
  if (amount <= 0n || top <= 0n) return 0;
  return Math.max(1, Number((amount * 1000n) / top) / 10);
}

export function intervalName(start: number, period: Period): string {
  const options: Intl.DateTimeFormatOptions =
    PERIODS[period].interval === "hour"
      ? { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" }
      : { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" };
  return new Intl.DateTimeFormat("en-GB", options).format(start);
}

export function shortName(start: number, period: Period): string {
  const options: Intl.DateTimeFormatOptions =
    PERIODS[period].interval === "hour"
      ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" }
      : { day: "numeric", month: "short", timeZone: "UTC" };
  return new Intl.DateTimeFormat("en-GB", options).format(start);
}
