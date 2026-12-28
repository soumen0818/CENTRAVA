// Building blocks shared by route contracts: public IDs, timestamps and cursor pagination
// (api-guidelines.md §5).
import type { IdPrefix } from "@centrava/core";
import { z } from "zod";

/**
 * A public ID with one prefix, e.g. `publicId("key")` accepts `key_01jfz…` only. The suffix is a
 * TypeID: 26 characters of lower-case Crockford base32, the first one 0–7 (so it always decodes).
 */
export function publicId(prefix: IdPrefix) {
  return z
    .string()
    .regex(new RegExp(`^${prefix}_[0-7][0-9a-hjkmnp-tv-z]{25}$`))
    .meta({ description: `ID starting with \`${prefix}_\`.`, examples: [`${prefix}_01jfzq3v8se6fa5gq2k1v0m3xd`] });
}

/** An RFC 3339 timestamp in UTC, as every `*_at` field is sent. */
export const timestamp = z.iso.datetime().meta({ examples: ["2026-12-23T14:35:23.701Z"] });

/**
 * A time given by a caller: RFC 3339 with any offset. In UTC it must be in the years 1 to 9999. Year 0,
 * and the last hours of 9999 moved past it by an offset, are valid RFC 3339, but PostgreSQL does not read
 * them.
 */
export const instant = z.iso.datetime({ offset: true }).refine(
  (value) => {
    const time = new Date(value);
    return Number.isNaN(time.getTime()) || (time.getUTCFullYear() >= 1 && time.getUTCFullYear() <= 9999);
  },
  { message: "must be in the years 1 to 9999 (UTC)" },
);

export const DEFAULT_PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 100;

/** Query parameters of a list endpoint whose items have IDs with `prefix`. */
export function paginationQuery(prefix: IdPrefix) {
  return {
    limit: z
      .string()
      .regex(/^[0-9]{1,3}$/)
      .transform(Number)
      .pipe(z.number().int().min(1).max(MAX_PAGE_SIZE))
      .optional()
      .meta({ description: `How many items to return, 1–${MAX_PAGE_SIZE} (default ${DEFAULT_PAGE_SIZE}).` }),
    starting_after: publicId(prefix)
      .optional()
      .meta({ description: "Return the items after this one (the previous page's `next_cursor`)." }),
  };
}

/** A page of a list, newest first. */
export function listOf<T extends z.ZodType>(item: T, id: string) {
  return z
    .object({
      object: z.literal("list"),
      data: z.array(item),
      has_more: z.boolean().meta({ description: "Whether more items follow this page." }),
      next_cursor: z
        .string()
        .nullable()
        .meta({ description: "Pass as `starting_after` to get the next page; null on the last page." }),
    })
    .meta({ id, description: "A page of items, newest first." });
}

/** A token amount in raw integer units, as a decimal string (ADR-0012): never a JSON number. */
export const rawAmount = z
  .string()
  .regex(/^[0-9]{1,39}$/)
  .meta({ description: "Raw integer units of the asset, as a string.", examples: ["1250000000"] });

/** A signed raw amount: positive for a debit, negative for a credit, or a balance that can go below zero. */
export const signedRawAmount = z
  .string()
  .regex(/^-?[0-9]{1,39}$/)
  .meta({ description: "Raw integer units of the asset, as a string; may be negative.", examples: ["-1250000000"] });

/** The same amount for people: exact, using the asset's decimals, never rounded. */
export const formattedAmount = z
  .string()
  .meta({ description: "The amount in whole units, exact (never rounded).", examples: ["125"] });

/** The asset of an amount: enough to show and format it. */
export const AssetRefSchema = z
  .object({
    id: publicId("ast"),
    symbol: z.string().meta({ examples: ["USDC"] }),
    contract_id: z.string().meta({ description: "The token contract (`C…`)." }),
    decimals: z
      .number()
      .int()
      .meta({ examples: [7] }),
  })
  .meta({ id: "AssetRef", description: "The asset of an amount." });

/**
 * A half-open time range filter on list endpoints, as `name[gte]` (included) and `name[lt]`
 * (excluded), e.g. `created[gte]=2026-12-01T00:00:00Z&created[lt]=2026-12-02T00:00:00Z`.
 */
export function timeRangeQuery<const N extends string>(name: N, noun = "items") {
  const bound = instant.transform((value) => new Date(value)).optional();
  return {
    [`${name}[gte]`]: bound.meta({ description: `Only ${noun} ${name} at or after this time (RFC 3339).` }),
    [`${name}[lt]`]: bound.meta({ description: `Only ${noun} ${name} before this time (RFC 3339).` }),
  } as Record<`${N}[gte]` | `${N}[lt]`, typeof bound>;
}

/** `created[gte]` and `created[lt]`. */
export const createdRangeQuery = () => timeRangeQuery("created");

/** A query parameter that may be repeated (`status=open&status=investigating`); always a list after parsing. */
export function repeatableQuery<const T extends readonly [string, ...string[]]>(values: T) {
  const value = z.enum(values);
  return z
    .union([value, z.array(value).max(values.length)])
    .transform((v): T[number][] => (Array.isArray(v) ? v : [v]))
    .optional();
}

/** A ledger sequence in a query string: 1 to 2³¹−1. */
export const ledgerQuery = z
  .string()
  .regex(/^[0-9]{1,10}$/)
  .transform(Number)
  .pipe(z.number().int().min(1).max(2_147_483_647));

export function ledgerRangeQuery() {
  return {
    "ledger[gte]": ledgerQuery.optional().meta({ description: "Only items from this ledger on (included)." }),
    "ledger[lt]": ledgerQuery.optional().meta({ description: "Only items before this ledger (excluded)." }),
  };
}

/**
 * `expand[]=…` (api-guidelines.md §6): related objects to include instead of their IDs. Repeat the
 * parameter for several (`expand[]=customer&expand[]=evidence`).
 */
export function expandQuery<const T extends readonly [string, ...string[]]>(values: T) {
  return {
    "expand[]": repeatableQuery(values).meta({
      description: `Related objects to include: ${values.map((v) => `\`${v}\``).join(", ")}.`,
    }),
  };
}
