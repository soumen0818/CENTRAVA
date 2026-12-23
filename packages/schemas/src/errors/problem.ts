// The error response body: RFC 9457 Problem Details plus Centrava's stable `code` and `request_id`
// (docs/api/api-guidelines.md §7). Sent with `Content-Type: application/problem+json`.
import { z } from "zod";
import { ERROR_CODES } from "./catalogue.js";

export const PROBLEM_CONTENT_TYPE = "application/problem+json";

/** Why one field failed; stable, so clients can map them to form messages. */
export const FIELD_ERROR_CODES = [
  "required",
  "invalid_type",
  "invalid_format",
  "invalid_value",
  "too_small",
  "too_big",
  "unknown_field",
  "invalid",
] as const;

export type FieldErrorCode = (typeof FIELD_ERROR_CODES)[number];

export const FieldErrorSchema = z
  .object({
    field: z.string().meta({
      description: "Where the problem is: `body.`, `query.` or `params.` followed by the field path.",
      examples: ["body.customer"],
    }),
    code: z.enum(FIELD_ERROR_CODES).meta({ description: "Why the field failed." }),
    message: z.string().meta({ description: "Explanation for developers. Do not parse it.", examples: ["Required"] }),
  })
  .meta({ id: "FieldError", description: "One field that failed validation." });

export type FieldError = z.infer<typeof FieldErrorSchema>;

export const ProblemSchema = z
  .object({
    type: z.url().meta({ description: "URI of the documentation for this error code." }),
    title: z.string().meta({ description: "Short summary of the error code. Stable per code; do not parse it." }),
    status: z.int().min(400).max(599).meta({ description: "The HTTP status code." }),
    code: z.enum(ERROR_CODES).meta({ description: "Stable machine-readable error code. Branch on this field." }),
    detail: z.string().meta({ description: "Explanation of this occurrence, for developers. Do not parse it." }),
    request_id: z.string().meta({
      description: "The request ID, also sent in the `Centrava-Request-Id` header. Quote it when reporting a problem.",
      examples: ["req_01jfzq3v8se6fa5gq2k1v0m3xd"],
    }),
    errors: z.array(FieldErrorSchema).optional().meta({ description: "Present when individual fields failed." }),
  })
  .meta({
    id: "Problem",
    description: "An error, as RFC 9457 Problem Details with a stable `code`.",
    examples: [
      {
        type: "https://github.com/soumen0818/CENTRAVA/blob/main/docs/api/errors.md#validation_failed",
        title: "Validation failed",
        status: 400,
        code: "validation_failed",
        detail: "1 field failed validation.",
        request_id: "req_01jfzq3v8se6fa5gq2k1v0m3xd",
        errors: [{ field: "body.customer", code: "required", message: "Required" }],
      },
    ],
  });

export type Problem = z.infer<typeof ProblemSchema>;
