// Token buckets (P5-T06, api-guidelines.md §9). A bucket holds up to `burst` tokens and refills at
// `perSecond` tokens per second; each request takes one. So a client may send `burst` requests at
// once, then `perSecond` per second for as long as it likes.
//
// Integer arithmetic only: tokens are counted in thousandths, and refill per millisecond equals
// `perSecond` thousandths, so no rounding error builds up.
//
// Buckets live in this process. A full bucket is the same as no bucket, so full ones are dropped
// first when the store reaches its bound; then the least recently used.

export interface BucketPolicy {
  /** Policy name for the RateLimit headers (`api_key`, `member`, `ip`, …). */
  readonly name: string;
  readonly burst: number;
  readonly perSecond: number;
}

export interface BucketResult {
  readonly allowed: boolean;
  /** Whole tokens left after this request. */
  readonly remaining: number;
  /** Seconds until the bucket is full again (at least 1). */
  readonly resetSeconds: number;
  /** When refused: seconds until one token is available (at least 1). */
  readonly retryAfterSeconds: number;
}

interface Bucket {
  /** Thousandths of a token. */
  milli: number;
  at: number;
}

const ONE = 1000;
export const DEFAULT_MAX_BUCKETS = 100_000;

export class TokenBuckets {
  private readonly buckets = new Map<string, Bucket>();
  private readonly capacity: number;

  constructor(
    readonly policy: BucketPolicy,
    private readonly maxBuckets = DEFAULT_MAX_BUCKETS,
    private readonly now: () => number = Date.now,
  ) {
    if (!Number.isSafeInteger(policy.burst) || policy.burst < 1) throw new Error("burst must be a positive integer");
    if (!Number.isSafeInteger(policy.perSecond) || policy.perSecond < 1) {
      throw new Error("perSecond must be a positive integer");
    }
    this.capacity = policy.burst * ONE;
  }

  /** Takes one token for `key` if there is one. */
  take(key: string): BucketResult {
    const at = this.now();
    const rate = this.policy.perSecond; // thousandths per millisecond
    const previous = this.buckets.get(key);
    let milli = this.capacity;
    if (previous !== undefined) {
      milli = Math.min(this.capacity, previous.milli + Math.max(0, at - previous.at) * rate);
      this.buckets.delete(key); // re-inserted below: the Map stays in least-recently-used order
    }
    const allowed = milli >= ONE;
    if (allowed) milli -= ONE;
    if (milli < this.capacity) this.store(key, { milli, at });
    return {
      allowed,
      remaining: Math.floor(milli / ONE),
      resetSeconds: Math.max(1, Math.ceil((this.capacity - milli) / rate / 1000)),
      retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil((ONE - milli) / rate / 1000)),
    };
  }

  /** Whether `key` has a token, without taking it. */
  peek(key: string): boolean {
    const previous = this.buckets.get(key);
    if (previous === undefined) return true;
    return previous.milli + Math.max(0, this.now() - previous.at) * this.policy.perSecond >= ONE;
  }

  get size(): number {
    return this.buckets.size;
  }

  private store(key: string, bucket: Bucket): void {
    if (this.buckets.size >= this.maxBuckets) this.makeRoom();
    this.buckets.set(key, bucket);
  }

  private makeRoom(): void {
    const at = this.now();
    for (const [key, bucket] of this.buckets) {
      if (bucket.milli + Math.max(0, at - bucket.at) * this.policy.perSecond >= this.capacity) this.buckets.delete(key);
    }
    for (const key of this.buckets.keys()) {
      if (this.buckets.size < this.maxBuckets) break;
      this.buckets.delete(key);
    }
  }
}
