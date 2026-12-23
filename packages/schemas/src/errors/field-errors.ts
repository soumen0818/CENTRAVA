// Turns Zod issues into the stable field errors of a problem document. Shared by the API (request
// validation) and, later, the dashboard forms, so both report the same codes.
import type { z } from "zod";
import type { FieldError, FieldErrorCode } from "./problem.js";

/** Where a field came from; the prefix of `FieldError.field`. */
export type InputLocation = "params" | "query" | "body" | "headers";

/** Field names can come from the client (unknown keys), so they are shortened before echoing. */
const MAX_SEGMENT_LENGTH = 64;
/** A huge invalid body must not produce a huge error document. */
export const MAX_FIELD_ERRORS = 50;

function segment(key: PropertyKey): string {
  const text = String(key);
  return text.length > MAX_SEGMENT_LENGTH ? `${text.slice(0, MAX_SEGMENT_LENGTH)}…` : text;
}

function fieldPath(location: InputLocation, path: readonly PropertyKey[]): string {
  return [location, ...path.map(segment)].join(".");
}

function codeFor(issue: z.core.$ZodIssue): FieldErrorCode {
  switch (issue.code) {
    case "invalid_type":
      // Parsing must use `reportInput: true`; otherwise every type error looks like "required".
      return issue.input === undefined ? "required" : "invalid_type";
    case "invalid_format":
      return "invalid_format";
    case "invalid_value":
      return "invalid_value";
    case "too_small":
      return "too_small";
    case "too_big":
      return "too_big";
    default:
      return "invalid";
  }
}

/**
 * One field error per problem; unknown keys become one `unknown_field` error each. Messages are
 * Zod's own (they describe the rule, never the rejected value) except for the two fixed ones below.
 * At most `MAX_FIELD_ERRORS` are returned.
 */
export function toFieldErrors(location: InputLocation, issues: readonly z.core.$ZodIssue[]): FieldError[] {
  return issues
    .flatMap((issue): FieldError[] => {
      if (issue.code === "unrecognized_keys") {
        return issue.keys.map((key) => ({
          field: fieldPath(location, [...issue.path, key]),
          code: "unknown_field",
          message: "Unknown field",
        }));
      }
      const code = codeFor(issue);
      return [
        { field: fieldPath(location, issue.path), code, message: code === "required" ? "Required" : issue.message },
      ];
    })
    .slice(0, MAX_FIELD_ERRORS);
}
