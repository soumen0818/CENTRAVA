// Routing IDs (ADR-0004): the 64-bit number inside a customer's muxed address or memo that tells
// Centrava who a payment is for.
//
// IDs are random, not sequential. With sequential IDs a one-digit typo in a memo is very likely
// another real customer's ID, so the money would be credited silently to the wrong person. With
// random 63-bit IDs a typo almost never hits a real ID, so it shows up as an unmatched deposit
// that someone looks at instead.
//
// The range is [1, 2^63−1]:
// - 0 is reserved, so a zero or default value (an empty field filled with 0 by some software) can
//   never name a customer.
// - 2^63−1 is the largest value a PostgreSQL `bigint` (signed 64-bit) holds, so every ID fits the
//   `deposit_addresses.routing_id` column and its CHECK constraint.
import { DomainError } from "@centrava/core";

/** Smallest routing ID ever allocated. 0 is reserved and never names a customer. */
export const ROUTING_ID_MIN = 1n;
/** Largest routing ID ever allocated: 2^63−1, the top of PostgreSQL `bigint`. */
export const ROUTING_ID_MAX = 2n ** 63n - 1n;

/** Fills `bytes` with cryptographically secure random bytes. Injected only by tests. */
export type RandomSource = (bytes: Uint8Array<ArrayBuffer>) => void;

/** The platform CSPRNG (Web Crypto; Node and browsers). Never `Math.random`. */
export const secureRandom: RandomSource = (bytes) => {
  globalThis.crypto.getRandomValues(bytes);
};

// A correct CSPRNG draws 0 with probability 2^-63 per try. Several zeros in a row mean the source
// is broken (for example a stub left in place), so we stop instead of looping forever.
const MAX_ZERO_DRAWS = 8;

/** True when `id` is a `bigint` in the allocation range [1, 2^63−1]. */
export function isRoutingId(id: unknown): id is bigint {
  return typeof id === "bigint" && id >= ROUTING_ID_MIN && id <= ROUTING_ID_MAX;
}

/**
 * Throws unless `id` is a routing ID that Centrava could have allocated. Use it before storing or
 * encoding an ID. Do not use it on IDs read from chain events: a payer can send any u64, and an
 * ID outside the range is simply one that matches no customer (an unmatched deposit).
 */
export function assertRoutingId(id: bigint, field = "routingId"): void {
  if (typeof id !== "bigint") {
    throw new DomainError("validation_failed", `${field} must be a bigint (never a JS number)`, {
      details: { field, reason: "id_not_bigint" },
    });
  }
  if (!isRoutingId(id)) {
    throw new DomainError("validation_failed", `${field} must be between 1 and 2^63-1`, {
      details: { field, reason: "id_out_of_range" },
    });
  }
}

/**
 * Draws a uniformly random routing ID in [1, 2^63−1].
 *
 * Method: read 8 random bytes as an unsigned 64-bit number and clear the top bit. That is exactly
 * uniform over [0, 2^63−1] (no modulo, so no bias). A 0 is thrown away and drawn again, which
 * keeps the rest exactly uniform.
 */
export function randomRoutingId(random: RandomSource = secureRandom): bigint {
  const bytes = new Uint8Array(8);
  const view = new DataView(bytes.buffer);
  for (let draw = 0; draw < MAX_ZERO_DRAWS; draw++) {
    bytes.fill(0);
    random(bytes);
    const id = view.getBigUint64(0, false) & ROUTING_ID_MAX;
    if (id !== 0n) return id;
  }
  throw new DomainError("invariant_violation", "random source returned zero repeatedly; refusing to allocate");
}

/** What one attempt to use a fresh routing ID reports: the stored value, or that the ID is taken. */
export type RoutingIdAttempt<T> = { readonly taken: false; readonly value: T } | { readonly taken: true };

export interface AllocateOptions {
  /** How many different IDs to try before giving up. Default 5. */
  maxAttempts?: number;
  random?: RandomSource;
}

/**
 * Draws random routing IDs until `attempt` manages to use one, and returns its value with the ID.
 *
 * `attempt` normally inserts the deposit address and reports `{ taken: true }` when the unique
 * constraint `(destination_id, routing_id)` refused it (for example `INSERT … ON CONFLICT DO
 * NOTHING` that returned no row). The database constraint is the real guarantee; this loop only
 * makes a collision invisible to the caller.
 *
 * A collision is extremely rare: even with a billion addresses on one destination, a new random ID
 * hits a used one about once in nine billion draws. Several in a row mean something is broken (a
 * bad random source, or an `attempt` that always reports taken), so after `maxAttempts` this
 * throws `DomainError("conflict")` instead of trying forever.
 */
export async function allocateRoutingId<T>(
  attempt: (routingId: bigint) => Promise<RoutingIdAttempt<T>>,
  options: AllocateOptions = {},
): Promise<{ routingId: bigint; value: T }> {
  const maxAttempts = options.maxAttempts ?? 5;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 100) {
    throw new DomainError("invariant_violation", "maxAttempts must be an integer from 1 to 100");
  }
  const random = options.random ?? secureRandom;
  for (let tries = 0; tries < maxAttempts; tries++) {
    const routingId = randomRoutingId(random);
    const result = await attempt(routingId);
    if (!result.taken) return { routingId, value: result.value };
  }
  throw new DomainError("conflict", `no free routing ID after ${maxAttempts} attempts`, {
    details: { reason: "routing_id_exhausted", attempts: maxAttempts },
  });
}
