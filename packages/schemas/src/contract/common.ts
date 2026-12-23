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
