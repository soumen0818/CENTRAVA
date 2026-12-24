// What one delivery attempt's result means (P6-T05, webhooks.md §5): pure functions, no I/O, so
// the retry schedule is tested with plain numbers.
//
// - 2xx: delivered.
// - 410 Gone: the receiver says the endpoint is gone for good. The delivery fails and the endpoint
//   is disabled (the organization is told through an exception).
// - 408, 429, 5xx, timeouts and network errors: temporary; retried on the schedule below.
// - Any other response (other 4xx, and 3xx: redirects are not followed): the receiver refused this
//   request, and the same request will be refused again. The delivery fails without retries; a
//   developer can retry it by hand once the receiver is fixed (P6-T06).
// - The URL was refused by the SSRF rules (say its host now resolves to a private address): retried,
//   because DNS may change back, and dead-lettered if it does not.
import type { DeliveryStatusAfterAttempt } from "@centrava/db";
import type { SafeFetchResult } from "../http/safe-fetch.js";

/** Delay before attempts 2–8, after the attempt before (webhooks.md §5): about 27½ hours in all. */
export const RETRY_SCHEDULE_MS: readonly number[] = [
  5_000, // 5 s
  5 * 60_000, // 5 min
  30 * 60_000, // 30 min
  2 * 3_600_000, // 2 h
  5 * 3_600_000, // 5 h
  10 * 3_600_000, // 10 h
  10 * 3_600_000, // 10 h
];

/** The first attempt plus one per scheduled retry. */
export const MAX_ATTEMPTS = RETRY_SCHEDULE_MS.length + 1;

/** ±20 %, so deliveries that failed together (an outage) do not all come back at the same moment. */
export const RETRY_JITTER = 0.2;

/** What the delivery log keeps of a response body, in UTF-8 bytes (`webhook_attempts` check). */
export const MAX_EXCERPT_BYTES = 2048;

/**
 * The delay after failed attempt `attemptNumber` (1-based) before the next one, or undefined when
 * that was the last attempt. `random` is in [0, 1): 0.5 gives the scheduled delay exactly.
 */
export function retryDelayMs(attemptNumber: number, random: number): number | undefined {
  if (!Number.isInteger(attemptNumber) || attemptNumber < 1) throw new RangeError("attemptNumber starts at 1");
  const base = RETRY_SCHEDULE_MS[attemptNumber - 1];
  if (base === undefined) return undefined;
  return Math.round(base * (1 - RETRY_JITTER + 2 * RETRY_JITTER * random));
}

export interface AttemptOutcome {
  readonly status: DeliveryStatusAfterAttempt;
  readonly nextAttemptAt: Date | null;
  readonly responseStatus: number | null;
  readonly responseBodyExcerpt: string | null;
  readonly errorCode: string | null;
  readonly endpointGone: boolean;
}

/** Error codes for a URL the SSRF rules refused (stored in `webhook_attempts.error_code`). */
function refusalCode(problem: string): string {
  switch (problem) {
    case "dns_failure":
      return "dns";
    case "timeout":
      return "timeout";
    default:
      return "ssrf_blocked";
  }
}

/**
 * Decides a delivery's next state from attempt number `attemptNumber`'s result. A `manual` attempt
 * (a retry by hand, P6-T06) is a single try: a retryable failure ends it `failed`, without automatic
 * retries and without a new dead letter; 410 still disables the endpoint.
 */
export function decideOutcome(
  result: SafeFetchResult | { readonly kind: "unsigned"; readonly errorCode: string },
  attemptNumber: number,
  now: Date,
  random: number,
  manual = false,
): AttemptOutcome {
  const retry = (fields: Pick<AttemptOutcome, "responseStatus" | "responseBodyExcerpt" | "errorCode">) => {
    if (manual) return { ...fields, status: "failed" as const, nextAttemptAt: null, endpointGone: false };
    const delay = retryDelayMs(attemptNumber, random);
    return delay === undefined
      ? { ...fields, status: "dead" as const, nextAttemptAt: null, endpointGone: false }
      : {
          ...fields,
          status: "failed_retrying" as const,
          nextAttemptAt: new Date(now.getTime() + delay),
          endpointGone: false,
        };
  };

  switch (result.kind) {
    case "response": {
      const fields = {
        responseStatus: result.status,
        responseBodyExcerpt: excerpt(result.body),
        errorCode: null,
      };
      const status = result.status;
      if (status >= 200 && status <= 299) {
        return { ...fields, status: "succeeded", nextAttemptAt: null, endpointGone: false };
      }
      if (status === 410) return { ...fields, status: "failed", nextAttemptAt: null, endpointGone: true };
      if (status === 408 || status === 429 || status >= 500) return retry(fields);
      return { ...fields, status: "failed", nextAttemptAt: null, endpointGone: false };
    }
    case "refused":
      return retry({ responseStatus: null, responseBodyExcerpt: null, errorCode: refusalCode(result.problem) });
    case "failed":
      return retry({ responseStatus: null, responseBodyExcerpt: null, errorCode: result.reason });
    case "unsigned":
      return retry({ responseStatus: null, responseBodyExcerpt: null, errorCode: result.errorCode });
  }
}

/**
 * At most `MAX_EXCERPT_BYTES` UTF-8 bytes of a body, cut on a character boundary, without NUL
 * characters (PostgreSQL text cannot hold them). Null for an empty body.
 */
export function excerpt(body: string): string | null {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: removing NUL is the point
  const clean = body.replace(/\u0000/g, "");
  if (clean.length === 0) return null;
  const bytes = Buffer.from(clean, "utf8");
  if (bytes.length <= MAX_EXCERPT_BYTES) return clean;
  let end = MAX_EXCERPT_BYTES;
  // Step back over continuation bytes (10xxxxxx) to the start of the cut character.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString("utf8");
}
