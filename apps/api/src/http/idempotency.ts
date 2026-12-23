// Idempotency-Key handling (P5-T05, api-guidelines.md §8; IETF draft-ietf-httpapi-idempotency-key-header-09).
//
// A protected POST with an `Idempotency-Key` runs inside one shared tenant transaction: the key's
// advisory lock, the key row, the handler's own changes (every `tenantTx` in the handler joins) and
// the stored response all commit together, or not at all. So a retry after a crash or an error
// simply runs again, a retry after success gets the stored response, and a key is never stuck.
import { createHash } from "node:crypto";
import {
  type AppDatabase,
  claimIdempotencyKey,
  completeIdempotencyKey,
  type IdempotentRequest,
  lockIdempotencyKey,
} from "@centrava/db";
import { type RouteContract, routeIdempotency } from "@centrava/schemas";
import { Inject, Injectable } from "@nestjs/common";
import type { Request, Response } from "express";
import { defer, lastValueFrom, type Observable } from "rxjs";
import { PRINCIPAL, type RequestWithPrincipal } from "../auth/principal.js";
import { APP_DATABASE } from "../database/database.module.js";
import { ApiError } from "./api-error.js";
import type { Reply } from "./response-status.js";

export const IDEMPOTENCY_KEY_HEADER = "idempotency-key";
/** Not in the draft (it defines no replay header); the name clients know from other APIs. */
export const REPLAYED_HEADER = "Idempotent-Replayed";
export const MAX_KEY_LENGTH = 255;

const INVALID_KEY =
  'Idempotency-Key must be a quoted string of 1 to 255 printable ASCII characters, for example "8e03978e-40d5-43e8-bc93-6894a57f9324".';

/**
 * Reads the header. The draft makes it a structured-field string (`"…"`, with `\"` and `\\`
 * escapes); the bare form (`8e03…`) many clients send is accepted too. Undefined when absent.
 */
export function parseIdempotencyKey(header: string | string[] | undefined): string | undefined {
  if (header === undefined) return undefined;
  // Node joins repeated headers with ", "; a key cannot be both.
  if (Array.isArray(header)) throw new ApiError("invalid_request", "Send one Idempotency-Key header.");
  const raw = header.trim();
  let key: string;
  if (raw.startsWith('"')) {
    const match = /^"((?:[\x20\x21\x23-\x5b\x5d-\x7e]|\\["\\])*)"$/.exec(raw);
    if (match === null) throw new ApiError("invalid_request", INVALID_KEY);
    key = (match[1] ?? "").replace(/\\(["\\])/g, "$1");
  } else {
    if (!/^[\x21\x23-\x2b\x2d-\x7e]+$/.test(raw)) throw new ApiError("invalid_request", INVALID_KEY);
    key = raw;
  }
  if (key.length === 0 || key.length > MAX_KEY_LENGTH) throw new ApiError("invalid_request", INVALID_KEY);
  return key;
}

/** JSON with object keys sorted at every level, so key order and whitespace do not matter. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([name, item]) => `${JSON.stringify(name)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** SHA-256 of method, path, query and body: what "the same request" means for a key. */
export function requestFingerprint(method: string, path: string, query: unknown, body: unknown): Uint8Array {
  const canonical = canonicalJson([method.toUpperCase(), path, query ?? {}, body ?? null]);
  return new Uint8Array(createHash("sha256").update(canonical).digest());
}

function samePrint(a: Uint8Array, b: Uint8Array): boolean {
  return Buffer.from(a).equals(Buffer.from(b));
}

function principalOf(request: Request) {
  const principal = (request as RequestWithPrincipal)[PRINCIPAL];
  if (principal === undefined) throw new Error("transactional route reached without a principal");
  return principal;
}

@Injectable()
export class IdempotencyService {
  constructor(@Inject(APP_DATABASE) private readonly database: AppDatabase) {}

  /** Runs the request in one tenant transaction that the handler's `tenantTx` calls join. */
  private inTransaction(request: Request, respond: () => Observable<Reply>): Observable<Reply> {
    const principal = principalOf(request);
    return defer(() => this.database.sharedTenantTx(principal, () => lastValueFrom(respond())));
  }

  /**
   * Runs `respond` (the handler, already serialized) under the route's idempotency rules. Call
   * after validation and authorization: a replay is only served to a caller allowed to make the
   * request.
   */
  handle(
    contract: RouteContract,
    request: Request,
    response: Response,
    respond: () => Observable<Reply>,
    options: { transactional: boolean } = { transactional: false },
  ): Observable<Reply> {
    const mode = routeIdempotency(contract);
    const header = request.headers[IDEMPOTENCY_KEY_HEADER];
    /** Without a key: as is, or in one shared transaction when the route needs it (audited). */
    const plain = () => (options.transactional ? this.inTransaction(request, respond) : respond());
    if (mode === "unsupported") {
      // Refused, not ignored, on POST: the client must not believe the request is protected.
      if (header !== undefined && contract.method === "post") {
        throw new ApiError("invalid_request", "This endpoint does not accept an Idempotency-Key.");
      }
      return plain();
    }
    const key = parseIdempotencyKey(header);
    if (key === undefined) {
      if (mode === "required") {
        throw new ApiError("idempotency_key_missing", "This endpoint requires an Idempotency-Key header.");
      }
      return plain();
    }
    const principal = principalOf(request);

    const path = request.originalUrl.split("?")[0] ?? request.path;
    const idempotent: IdempotentRequest = {
      key,
      fingerprint: requestFingerprint(request.method, path, request.query, request.body),
      method: request.method.toUpperCase(),
      path,
    };
    return defer(() =>
      this.database.sharedTenantTx(principal, async (tx) => {
        if (!(await lockIdempotencyKey(tx, principal, key))) {
          throw new ApiError(
            "idempotency_request_in_progress",
            "A request with this Idempotency-Key is still running. Retry shortly.",
          );
        }
        const claim = await claimIdempotencyKey(tx, principal, idempotent);
        if (claim.state === "seen") {
          if (!samePrint(claim.fingerprint, idempotent.fingerprint)) {
            throw new ApiError(
              "idempotency_key_reused",
              "This Idempotency-Key was already used for a different request. Use a new key for a new request.",
            );
          }
          if (!claim.completed) {
            // Not written by this code (rows are completed in the transaction that creates them).
            throw new ApiError(
              "idempotency_request_in_progress",
              "A request with this Idempotency-Key is still running. Retry shortly.",
            );
          }
          response.setHeader(REPLAYED_HEADER, "true");
          return {
            // The original status: a get-or-create answer stays 201 or 200 on every retry.
            status: claim.responseStatus ?? contract.response.status,
            body:
              claim.responseBody === null && contract.response.schema === undefined ? undefined : claim.responseBody,
          };
        }
        const reply = await lastValueFrom(respond());
        await completeIdempotencyKey(tx, key, reply.status, reply.body);
        return reply;
      }),
    );
  }
}
