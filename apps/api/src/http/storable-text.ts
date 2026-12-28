// PostgreSQL stores neither the NUL character nor half of a surrogate pair. JSON can carry both, so
// without this check such a request ends as a server error instead of naming the field.
import { type InputLocation, toFieldErrors } from "@centrava/schemas";
import type { z } from "zod";

/** Field errors for every such text in a value that already passed its schema (which bounds its depth). */
export function unstorableText(location: InputLocation, value: unknown): ReturnType<typeof toFieldErrors> {
  const issues: z.core.$ZodIssue[] = [];
  const visit = (current: unknown, path: PropertyKey[]): void => {
    if (typeof current === "string") {
      if (current.includes("\0") || !current.isWellFormed()) {
        const message = "contains a character that cannot be stored (NUL or half of a character)";
        issues.push({ code: "custom", path, message, input: undefined });
      }
    } else if (Array.isArray(current)) {
      for (const [index, item] of current.entries()) visit(item, [...path, index]);
    } else if (typeof current === "object" && current !== null && !(current instanceof Date)) {
      for (const [key, item] of Object.entries(current)) visit(item, [...path, key]);
    }
  };
  visit(value, []);
  return toFieldErrors(location, issues);
}
