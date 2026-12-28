// Validates a request against its route contract. Strict: unknown query parameters and body fields
// are rejected (never silently ignored), a body is only accepted where the contract declares one,
// and it must be JSON.
import { type InputLocation, type RouteContract, type RouteInput, toFieldErrors } from "@centrava/schemas";
import type { Request } from "express";
import { z } from "zod";
import { ApiError } from "./api-error.js";
import { unstorableText } from "./storable-text.js";

const NO_PARAMETERS = z.strictObject({});

function hasBody(request: Request): boolean {
  const length = request.headers["content-length"];
  return request.headers["transfer-encoding"] !== undefined || (length !== undefined && length !== "0");
}

export function validateRequest<C extends RouteContract>(contract: C, request: Request): RouteInput<C> {
  const declared = contract.request;
  if (declared?.body === undefined) {
    if (hasBody(request)) throw new ApiError("invalid_request", "This endpoint does not accept a request body.");
  } else if (hasBody(request) && request.is("application/json") === false) {
    throw new ApiError(
      "unsupported_media_type",
      "Send the request body as JSON with `Content-Type: application/json`.",
    );
  }

  const parts: [InputLocation, z.ZodType, unknown][] = [
    ["params", declared?.params ?? NO_PARAMETERS, request.params],
    ["query", declared?.query ?? NO_PARAMETERS, request.query],
  ];
  if (declared?.body !== undefined) parts.push(["body", declared.body, request.body]);

  const output: Record<string, unknown> = { params: undefined, query: undefined, body: undefined };
  const errors = parts.flatMap(([location, schema, value]) => {
    const result = schema.safeParse(value, { reportInput: true });
    if (result.success) {
      output[location] = result.data;
      return unstorableText(location, result.data);
    }
    return toFieldErrors(location, result.error.issues);
  });
  if (errors.length > 0) {
    if (errors.every((error) => error.code === "unknown_field")) {
      const names = errors.map((error) => `\`${error.field}\``).join(", ");
      throw new ApiError("unknown_parameter", `This endpoint does not accept ${names}.`, { errors });
    }
    const count = errors.length === 1 ? "1 field" : `${errors.length} fields`;
    throw new ApiError("validation_failed", `${count} failed validation.`, { errors });
  }
  return output as unknown as RouteInput<C>;
}

/**
 * Parses a handler's result with the contract's response schema. Fields the schema does not list
 * are dropped, so an internal column can never leak by accident; a result that does not match is a
 * bug and becomes `internal_error`.
 */
export function serializeResponse(contract: RouteContract, result: unknown): unknown {
  const schema = contract.response.schema;
  if (schema === undefined) {
    if (result !== undefined)
      throw new Error(`${contract.operationId} returned a body for a ${contract.response.status} response`);
    return undefined;
  }
  const parsed = schema.safeParse(result);
  if (!parsed.success) {
    throw new Error(`${contract.operationId} returned a response that does not match its contract`, {
      cause: parsed.error,
    });
  }
  return parsed.data;
}
