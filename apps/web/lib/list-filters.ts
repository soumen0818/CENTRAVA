// List filters live in the page's URL (ux §4), so a filtered view can be shared, bookmarked and
// reached with the back button. This is the one place that reads them, checks them and turns them
// into API query parameters.
import { AUDIT_ACTIONS } from "./audit-actions";
import { EVENT_TYPES } from "./developer-options";
import { EXCEPTION_TYPES } from "./exception-types";

const id = (prefix: string) => new RegExp(`^${prefix}_[0-7][0-9a-hjkmnp-tv-z]{25}$`);
const oneOf = (...values: string[]) => new RegExp(`^(?:${values.join("|")})$`);

/** The API's largest ledger is 2³¹−1; one less here, because "to ledger" is sent as "before the next one". */
const MAX_LEDGER = 2_147_483_646;

const isDay = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
  new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);
const isLedger = (value: string) => /^[1-9]\d{0,9}$/.test(value) && Number(value) <= MAX_LEDGER;

const CHECKS = {
  status: (value: string) => oneOf("credited", "unmatched", "failed").test(value),
  delivery_status: (value: string) => oneOf("pending", "succeeded", "failed_retrying", "failed", "dead").test(value),
  run_status: (value: string) => oneOf("running", "matched", "discrepancy", "incomplete", "failed").test(value),
  exception_status: (value: string) => oneOf("open", "investigating", "resolved", "dismissed", "any").test(value),
  exception_type: (value: string) => Object.hasOwn(EXCEPTION_TYPES, value),
  severity: (value: string) => oneOf("critical", "warning", "info").test(value),
  type: (value: string) => Object.hasOwn(EVENT_TYPES, value),
  action: (value: string) => Object.hasOwn(AUDIT_ACTIONS, value),
  actor: (value: string) => id("(?:usr|key)").test(value),
  kind: (value: string) => oneOf("transfer", "burn", "clawback").test(value),
  customer: (value: string) => id("cus").test(value),
  deposit_address: (value: string) => id("addr").test(value),
  destination: (value: string) => id("dst").test(value),
  asset: (value: string) => id("ast").test(value),
  exception: (value: string) => id("exc").test(value),
  transaction_hash: (value: string) => /^[0-9a-f]{64}$/.test(value),
  /** First and last day, both included, in UTC: the same link means the same period for everyone. */
  from: isDay,
  to: isDay,
  ledger_from: isLedger,
  ledger_to: isLedger,
} as const;

export type FilterName = keyof typeof CHECKS;
export type FilterValues = Partial<Record<FilterName, string>>;

export interface ParsedFilters {
  readonly values: FilterValues;
  /**
   * Filters in the URL that make no sense. The page must say so: silently showing unfiltered
   * records under a "filtered" link would mislead.
   */
  readonly invalid: readonly FilterName[];
}

export function readFilters(params: { get(name: string): string | null }, names: readonly FilterName[]): ParsedFilters {
  const values: FilterValues = {};
  const invalid: FilterName[] = [];
  for (const name of names) {
    const value = params.get(name)?.trim();
    if (!value) continue;
    if (CHECKS[name](value)) values[name] = value;
    else invalid.push(name);
  }
  return { values, invalid };
}

/** The query string for a set of filters (`?status=credited`), or "" for none. Always the first page. */
export function filterSearch(values: Readonly<Record<string, string | undefined>>): string {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(values)) if (value) search.set(name, value);
  const text = search.toString();
  return text === "" ? "" : `?${text}`;
}

const DAY_MS = 86_400_000;

/** The start of the first day and the end of the last one, as the API's half-open range. */
export function dayRange({ from, to }: Pick<FilterValues, "from" | "to">): { start?: string; end?: string } {
  return {
    ...(from ? { start: `${from}T00:00:00.000Z` } : {}),
    ...(to ? { end: new Date(Date.parse(`${to}T00:00:00Z`) + DAY_MS).toISOString() } : {}),
  };
}

/** API parameters: inclusive days and ledgers become the API's half-open ranges. */
export function toApiFilters({ from, to, ledger_from, ledger_to, delivery_status, ...rest }: FilterValues) {
  const { start, end } = dayRange({ ...(from ? { from } : {}), ...(to ? { to } : {}) });
  return {
    ...rest,
    ...(delivery_status ? { status: delivery_status } : {}),
    ...(start ? { "created[gte]": start } : {}),
    ...(end ? { "created[lt]": end } : {}),
    ...(ledger_from ? { "ledger[gte]": ledger_from } : {}),
    ...(ledger_to ? { "ledger[lt]": String(Number(ledger_to) + 1) } : {}),
  };
}

/** A page cursor from the URL, or undefined if it is not an ID of this list. */
export function readCursor(params: { get(name: string): string | null }, prefix: string): string | undefined {
  const value = params.get("starting_after");
  return value !== null && id(prefix).test(value) ? value : undefined;
}

/** Whether a path segment is a public ID with this prefix. */
export function isPublicId(value: string, prefix: string): boolean {
  return id(prefix).test(value);
}
