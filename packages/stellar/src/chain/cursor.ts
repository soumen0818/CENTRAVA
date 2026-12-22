// RPC `getEvents` cursors (verification log V43). A cursor has the same form as an event ID,
// `<19-digit TOID>-<10-digit event index>`, with TOID = ledger << 32 | tx << 12 | op. It takes two
// forms:
//
// - the ID of the last event returned (page was full): more events of that ledger may follow
// - an end-of-ledger marker `(L << 32 | 0xFFFFFFFF)-4294967295`: ledger L was scanned completely
//
// The RPC scans at most 10,000 ledgers per request, so a page with fewer events than the limit does
// not mean the stream is caught up: only `nextLedger > latestLedger` does.

const CURSOR_PATTERN = /^([0-9]{19})-([0-9]{10})$/;
const LOW_32_BITS = 0xffff_ffffn;
/** A TOID is a signed 64-bit number (19 digits), so ledgers above 2^31 − 1 cannot appear in one. */
export const MAX_CURSOR_LEDGER = 0x7fff_ffff;
const MAX_EVENT_INDEX = 4_294_967_295n;

/** Where a cursor points. */
export interface CursorPosition {
  /** The ledger of the last position covered. */
  readonly ledger: number;
  /** True when that ledger was scanned completely (end-of-ledger marker). */
  readonly ledgerComplete: boolean;
  /** The first ledger whose events may not have been returned yet. */
  readonly nextLedger: number;
}

/** True for a string in event-ID / cursor form. */
export function isCursor(value: unknown): value is string {
  return typeof value === "string" && CURSOR_PATTERN.test(value);
}

/** Parses a cursor; returns null when it is not in cursor form or its ledger is out of range. */
export function parseCursor(cursor: string): CursorPosition | null {
  const match = typeof cursor === "string" ? CURSOR_PATTERN.exec(cursor) : null;
  if (match?.[1] === undefined || match[2] === undefined) return null;
  const toid = BigInt(match[1]);
  const index = BigInt(match[2]);
  if (index > MAX_EVENT_INDEX) return null;
  const ledger = Number(toid >> 32n);
  if (!Number.isSafeInteger(ledger) || ledger < 1 || ledger > MAX_CURSOR_LEDGER) return null;
  const ledgerComplete = (toid & LOW_32_BITS) === LOW_32_BITS && index === MAX_EVENT_INDEX;
  return { ledger, ledgerComplete, nextLedger: ledgerComplete ? ledger + 1 : ledger };
}

/** The cursor meaning "ledger `ledger` and everything before it has been scanned". */
export function endOfLedgerCursor(ledger: number): string {
  if (!Number.isSafeInteger(ledger) || ledger < 1 || ledger > MAX_CURSOR_LEDGER) {
    throw new RangeError("ledger must be an integer from 1 to 2^31-1");
  }
  const toid = (BigInt(ledger) << 32n) | LOW_32_BITS;
  return `${toid.toString().padStart(19, "0")}-${MAX_EVENT_INDEX.toString()}`;
}

/** Cursor order is chain order: fixed-width strings compare like their numbers. */
export function compareCursors(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
