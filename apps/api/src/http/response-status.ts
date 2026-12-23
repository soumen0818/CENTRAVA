// The success status of a response. Routes answer the status in their contract; a get-or-create
// route (contract `response.existing`) answers that other status when the object already existed.
// The status travels with the serialized body (`Reply`), so the idempotency layer stores it and a
// replay repeats it.
import type { RouteContract } from "@centrava/schemas";
import type { Response } from "express";
import { serializeResponse } from "./request-validation.js";

const EXISTING = Symbol("centrava:existing");

export interface Existing<T> {
  readonly [EXISTING]: true;
  readonly body: T;
}

/** Returned by a get-or-create handler when it found the object instead of creating it. */
export function existing<T>(body: T): Existing<T> {
  return { [EXISTING]: true, body };
}

function isExisting(value: unknown): value is Existing<unknown> {
  return typeof value === "object" && value !== null && EXISTING in value;
}

/** A serialized success response. */
export interface Reply {
  readonly status: number;
  readonly body: unknown;
}

export function toReply(contract: RouteContract, result: unknown): Reply {
  if (isExisting(result)) {
    if (contract.response.existing === undefined) {
      throw new Error(`${contract.operationId} returned existing(…) but its contract has no existing status`);
    }
    return { status: contract.response.existing.status, body: serializeResponse(contract, result.body) };
  }
  return { status: contract.response.status, body: serializeResponse(contract, result) };
}

/**
 * Sends `status` instead of the route's fixed `@HttpCode`. Nest 12.6.3 applies that code once,
 * before the handler runs (`RouterExecutionContext`: `setStatus`, then the handler, then
 * `ExpressAdapter.reply` without a status), so setting it here, after the handler and the
 * transaction, is what the client receives (verification log V67; covered by the integration
 * tests of `POST /v1/deposit-addresses`).
 */
export function sendWithStatus(response: Response, status: number): void {
  response.status(status);
}
