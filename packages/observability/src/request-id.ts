// Request IDs (docs/api/api-guidelines.md §10). Every response carries a server-generated
// `Centrava-Request-Id` (`req_` + a time-ordered TypeID), which also appears on every log line and
// in every error document. A client may send its own `X-Request-Id`: a well-formed value is echoed
// back and logged as `clientRequestId`, but it never replaces ours, so IDs stay unique and cannot be
// forged into someone else's logs.
import type { IncomingMessage, ServerResponse } from "node:http";
import { encodeTypeId, newUuid } from "@centrava/core";

export const REQUEST_ID_HEADER = "centrava-request-id";
export const CLIENT_REQUEST_ID_HEADER = "x-request-id";

/** Conservative format: prevents log injection and unbounded header values. */
const VALID_CLIENT_REQUEST_ID = /^[A-Za-z0-9._:-]{8,128}$/;

/** A new request ID, e.g. `req_01jfzq3v8se6fa5gq2k1v0m3xd`. */
export function newRequestId(): string {
  return encodeTypeId("req", newUuid());
}

/** The client's `X-Request-Id` when it is well-formed; otherwise `undefined` (ignored, not echoed). */
export function clientRequestId(incoming: string | string[] | undefined): string | undefined {
  const value = Array.isArray(incoming) ? incoming[0] : incoming;
  return value !== undefined && VALID_CLIENT_REQUEST_ID.test(value) ? value : undefined;
}

/** `genReqId` for pino-http: creates the request ID and sets the response headers. */
export function genRequestId(req: IncomingMessage, res: ServerResponse): string {
  const id = newRequestId();
  res.setHeader(REQUEST_ID_HEADER, id);
  const client = clientRequestId(req.headers[CLIENT_REQUEST_ID_HEADER]);
  if (client !== undefined) res.setHeader(CLIENT_REQUEST_ID_HEADER, client);
  return id;
}
