// Retries with exponential backoff and full jitter (indexer-and-processing.md §7: cap 30 s). Only
// errors marked retryable are retried; everything else is returned to the caller at once.
import { isChainSourceError } from "./errors.js";

export interface RetryOptions {
  /** Total tries, the first included. Default 5. */
  readonly maxAttempts?: number;
  /** Delay before the first retry, before jitter. Default 250 ms. */
  readonly baseDelayMs?: number;
  /** Upper bound of any delay. Default 30 s. */
  readonly maxDelayMs?: number;
  /** Injected in tests. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** Uniform in [0, 1). Injected in tests. Jitter only spreads load, so Math.random is fine here. */
  readonly random?: () => number;
}

export const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The delay before retry number `retry` (1-based): a random value in [0, min(max, base · 2^(retry−1))]
 * ("full jitter"), but never less than what the server asked for with Retry-After.
 */
export function backoffDelay(
  retry: number,
  options: { baseDelayMs: number; maxDelayMs: number; random: () => number; retryAfterMs?: number },
): number {
  const ceiling = Math.min(options.maxDelayMs, options.baseDelayMs * 2 ** Math.min(retry - 1, 30));
  const jittered = Math.floor(options.random() * ceiling);
  return Math.min(options.maxDelayMs, Math.max(jittered, options.retryAfterMs ?? 0));
}

/** Runs `operation(attempt)` (attempt is 0-based) until it succeeds, fails non-retryably, or runs out of tries. */
export async function withRetry<T>(operation: (attempt: number) => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const maxAttempts = options.maxAttempts ?? 5;
  const baseDelayMs = options.baseDelayMs ?? 250;
  const maxDelayMs = options.maxDelayMs ?? 30_000;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) throw new RangeError("maxAttempts must be a positive integer");
  if (!(baseDelayMs >= 0) || !(maxDelayMs >= baseDelayMs)) throw new RangeError("delays must satisfy 0 ≤ base ≤ max");
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;

  for (let attempt = 0; ; attempt++) {
    try {
      return await operation(attempt);
    } catch (error) {
      const retryable = isChainSourceError(error) && error.retryable;
      if (!retryable || attempt + 1 >= maxAttempts) throw error;
      const retryAfterMs = error.details.retryAfterMs;
      await sleep(
        backoffDelay(attempt + 1, {
          baseDelayMs,
          maxDelayMs,
          random,
          ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
        }),
      );
    }
  }
}
