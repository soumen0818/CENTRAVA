// Rate-limit counters for Better Auth's own limits (sign-in and sign-up: 3 per 10 s per client
// address; password reset and verification email: 3 per minute; everything else: 100 per minute, except the reads
// named in better-auth.ts).
//
// Better Auth's built-in "memory" storage is one map shared by the whole process. This store
// belongs to one Better Auth instance instead (tests start several), keeps the same fixed-window
// rule, and is bounded so a flood of distinct addresses cannot grow memory without limit. Counters
// are per process: shared limits across API replicas come with P5-T06.
import type { BetterAuthOptions } from "better-auth";

type RateLimitStorage = NonNullable<NonNullable<BetterAuthOptions["rateLimit"]>["customStorage"]>;

interface Window {
  count: number;
  /** Epoch milliseconds when this window ends. */
  endsAt: number;
}

export const DEFAULT_MAX_KEYS = 50_000;

export function createRateLimitStore(options: { maxKeys?: number; now?: () => number } = {}): RateLimitStorage {
  const maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
  const now = options.now ?? Date.now;
  const windows = new Map<string, Window>();

  function makeRoom(at: number): void {
    if (windows.size < maxKeys) return;
    for (const [key, window] of windows) if (window.endsAt <= at) windows.delete(key);
    // Still full of live windows: forget the oldest ones (Map keeps insertion order).
    for (const key of windows.keys()) {
      if (windows.size < maxKeys) break;
      windows.delete(key);
    }
  }

  return {
    async consume(key, rule) {
      const at = now();
      const current = windows.get(key);
      if (current !== undefined && current.endsAt > at) {
        if (current.count >= rule.max) {
          return { allowed: false, retryAfter: Math.ceil((current.endsAt - at) / 1000) };
        }
        current.count += 1;
        return { allowed: true, retryAfter: null };
      }
      windows.delete(key);
      makeRoom(at);
      windows.set(key, { count: 1, endsAt: at + rule.window * 1000 });
      return { allowed: true, retryAfter: null };
    },
  };
}
