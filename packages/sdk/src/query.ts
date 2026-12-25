// Turns friendly parameters into the API's query: numbers and dates into strings, `created: { gte }`
// into `created[gte]`, `expand` into `expand[]`.
//
// An undefined filter is refused, not dropped. `deposits.list({ customer: user.centravaId })` with a
// missing ID would otherwise return every customer's deposits.

type Bound<Name extends string> = Name extends "ledger" ? number : Date | string;
type RangeName<Query> = keyof Query extends infer Key ? (Key extends `${infer Name}[gte]` ? Name : never) : never;
type Simplify<T> = { [K in keyof T]: T[K] };

/** The parameters of a list, derived from the generated query type so that they cannot drift apart. */
export type ListParams<Query> = Simplify<
  {
    [K in keyof Query as K extends `${string}[${string}]` ? never : K]: K extends "limit" | "as_of_ledger"
      ? number
      : Query[K];
  } & {
    /** Half-open: `gte` is included, `lt` is not, so consecutive ranges never overlap. */
    [Name in RangeName<Query>]?: { gte?: Bound<Name>; lt?: Bound<Name> };
  } & ("expand[]" extends keyof Query
      ? { expand?: Extract<Query["expand[]" & keyof Query], readonly unknown[]> }
      : unknown)
>;

export function encodeQuery<Query>(params: object): Query {
  const query: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(params)) {
    if (name === "expand") {
      query["expand[]"] = encodeList(name, value);
    } else if (Array.isArray(value)) {
      query[name] = encodeList(name, value);
    } else if (isRange(value)) {
      const bounds = Object.entries(value);
      if (bounds.length === 0) throw new TypeError(`${name} is an empty range: set gte or lt, or leave it out`);
      for (const [bound, at] of bounds) query[`${name}[${bound}]`] = encodeValue(`${name}.${bound}`, at);
    } else {
      query[name] = encodeValue(name, value);
    }
  }
  return query as Query;
}

const isRange = (value: unknown): value is object =>
  typeof value === "object" && value !== null && !(value instanceof Date);

function encodeList(name: string, value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new TypeError(`${name} must list at least one value, or be left out`);
  }
  return value.map((entry) => encodeValue(name, entry));
}

function encodeValue(name: string, value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (value === undefined || value === null) {
    throw new TypeError(`${name} is ${value}: give it a value, or leave it out to not filter by it`);
  }
  throw new TypeError(`${name} must be a string, a whole number or a valid Date`);
}

/** An ID for a URL. An empty one would silently call another endpoint (the list). */
export function pathId(value: string): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new TypeError(`expected an ID such as "dep_…", got ${value === "" ? "an empty string" : typeof value}`);
  }
  return value;
}
