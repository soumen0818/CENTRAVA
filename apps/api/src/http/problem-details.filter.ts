// Every error leaves the API as an RFC 9457 problem document with a catalogue code
// (docs/api/api-guidelines.md §7). Unexpected errors become `internal_error` with a generic detail:
// the stack trace, SQL and hostnames go to the logs (with the request ID), never to the client.
import { DomainError, type DomainErrorCode } from "@centrava/core";
import { newRequestId, REQUEST_ID_HEADER } from "@centrava/observability";
import {
  ERROR_CATALOGUE,
  type ErrorCode,
  errorTypeUri,
  type FieldError,
  PROBLEM_CONTENT_TYPE,
  type Problem,
} from "@centrava/schemas";
import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException } from "@nestjs/common";
import type { Request, Response } from "express";
import { ApiError } from "./api-error.js";

interface Mapped {
  code: ErrorCode;
  detail: string;
  errors?: readonly FieldError[] | undefined;
  headers?: Readonly<Record<string, string>>;
}

const INTERNAL: Mapped = {
  code: "internal_error",
  detail: "An unexpected error occurred. It was logged with this request ID.",
};

const DOMAIN_CODES: Record<DomainErrorCode, ErrorCode> = {
  validation_failed: "validation_failed",
  invalid_id: "invalid_id",
  invalid_amount: "invalid_amount",
  resource_not_found: "resource_not_found",
  conflict: "conflict",
  invariant_violation: "internal_error",
};

/**
 * Nest raises `HttpException`s only from its own machinery (our code throws `ApiError` or
 * `DomainError`); the one that matters is the router's 404 for an unknown path.
 */
const HTTP_EXCEPTION_CODES: Readonly<Record<number, ErrorCode>> = {
  400: "invalid_request",
  401: "unauthenticated",
  403: "permission_denied",
  404: "route_not_found",
  405: "route_not_found",
  413: "payload_too_large",
  415: "unsupported_media_type",
  429: "rate_limited",
  503: "service_unavailable",
};

/** Errors from Express and body-parser carry an HTTP `status` and `expose: true` (http-errors). */
interface ClientHttpError {
  status: number;
  expose: true;
  type?: string;
}

function isClientHttpError(error: unknown): error is ClientHttpError {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as Partial<ClientHttpError>;
  return (
    candidate.expose === true &&
    typeof candidate.status === "number" &&
    candidate.status >= 400 &&
    candidate.status < 500
  );
}

function fromClientHttpError(error: ClientHttpError): Mapped {
  switch (error.type) {
    case "entity.parse.failed":
      return { code: "invalid_request", detail: "The request body is not valid JSON." };
    case "entity.too.large":
      return { code: "payload_too_large", detail: "The request body is larger than 100 KB." };
    case "charset.unsupported":
    case "encoding.unsupported":
      return {
        code: "unsupported_media_type",
        detail: "Send the request body as UTF-8 JSON without content encoding.",
      };
    default:
      return { code: "invalid_request", detail: "The request could not be read." };
  }
}

export function mapException(exception: unknown): Mapped {
  if (exception instanceof ApiError) {
    return { code: exception.code, detail: exception.detail, errors: exception.errors, headers: exception.headers };
  }
  if (exception instanceof DomainError) {
    const code = DOMAIN_CODES[exception.code];
    // Domain messages are written to be safe for clients (see DomainError), except broken invariants.
    return code === "internal_error" ? INTERNAL : { code, detail: exception.message };
  }
  if (exception instanceof HttpException) {
    // Nest's Express adapter wraps body-parser and URI errors, keeping the original as the cause.
    if (isClientHttpError(exception.cause)) return fromClientHttpError(exception.cause);
    const code = HTTP_EXCEPTION_CODES[exception.getStatus()];
    if (code === undefined) return INTERNAL;
    const detail =
      code === "route_not_found" ? "No endpoint matches this method and path." : ERROR_CATALOGUE[code].title;
    return { code, detail };
  }
  if (isClientHttpError(exception)) return fromClientHttpError(exception);
  return INTERNAL;
}

@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request & { id?: unknown }>();
    const response = http.getResponse<Response>();
    const mapped = mapException(exception);
    const { status, title } = ERROR_CATALOGUE[mapped.code];

    if (status >= 500) {
      // pino-http logs `res.err` (message and stack) on the request's completion line.
      response.err = exception instanceof Error ? exception : new Error(`non-Error thrown: ${String(exception)}`);
    }
    if (response.headersSent) {
      // Too late for a problem document: end the response so the client sees a broken transfer.
      response.destroy();
      return;
    }

    let requestId = typeof request.id === "string" ? request.id : undefined;
    if (requestId === undefined) {
      requestId = newRequestId();
      response.setHeader(REQUEST_ID_HEADER, requestId);
    }
    const body: Problem = {
      type: errorTypeUri(mapped.code),
      title,
      status,
      code: mapped.code,
      detail: mapped.detail,
      request_id: requestId,
      ...(mapped.errors === undefined || mapped.errors.length === 0 ? {} : { errors: [...mapped.errors] }),
    };
    for (const [name, value] of Object.entries(mapped.headers ?? {})) response.setHeader(name, value);
    response.status(status).type(PROBLEM_CONTENT_TYPE).send(JSON.stringify(body));
  }
}
