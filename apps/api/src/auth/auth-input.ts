// What Better Auth passes on to the database without looking at it. Its own checks stop at "is it text",
// so an ID that is no UUID, a NUL character or a huge limit would end as a server error.

/** Fields that name a row: our IDs are UUIDs (ADR-0017). `null` clears the active organization. */
const ID_FIELDS = ["organizationId", "userId", "invitationId", "id"];
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export interface RefusedInput {
  code: "INVALID_INPUT";
  message: string;
}

/** Why these fields (a JSON body, or the query) cannot be used, in Better Auth's error format. */
export function refusedAuthInput(fields: unknown): RefusedInput | undefined {
  if (typeof fields !== "object" || fields === null) return undefined;
  for (const [name, value] of Object.entries(fields)) {
    // Only text at the top level is ever used in a query; other shapes fail Better Auth's own checks.
    if (typeof value !== "string") continue;
    if (value.includes("\0") || !value.isWellFormed()) {
      return refused("The request has a character that cannot be stored (NUL or half of a character).");
    }
    if (ID_FIELDS.includes(name) && !UUID.test(value)) return refused(`\`${name}\` is not a valid ID.`);
    if (name === "membersLimit" && !/^\d{1,3}$/.test(value)) {
      return refused("`membersLimit` must be a whole number up to 999.");
    }
  }
  return undefined;
}

const refused = (message: string): RefusedInput => ({ code: "INVALID_INPUT", message });

/** The constraint that a query failed on because another request stored the same thing first. */
export function uniqueConstraintOf(error: unknown): string | undefined {
  const cause = (error as { cause?: { code?: unknown; constraint?: unknown } } | null | undefined)?.cause;
  return cause?.code === "23505" && typeof cause.constraint === "string" ? cause.constraint : undefined;
}
