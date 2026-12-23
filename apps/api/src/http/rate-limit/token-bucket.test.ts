import { describe, expect, it } from "vitest";
import { TokenBuckets } from "./token-bucket.js";

function clock(start = 1_000_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

describe("TokenBuckets", () => {
  it("allows the burst at once, then refuses with the time until the next token", () => {
    const time = clock();
    const buckets = new TokenBuckets({ name: "t", burst: 3, perSecond: 1 }, 10, time.now);
    expect([1, 2, 3].map(() => buckets.take("k").allowed)).toEqual([true, true, true]);
    const refused = buckets.take("k");
    expect(refused).toEqual({ allowed: false, remaining: 0, resetSeconds: 3, retryAfterSeconds: 1 });
    time.advance(999);
    expect(buckets.take("k").allowed).toBe(false);
    time.advance(1);
    expect(buckets.take("k")).toMatchObject({ allowed: true, remaining: 0 });
  });

  it("refills at the sustained rate, never above the burst", () => {
    const time = clock();
    const buckets = new TokenBuckets({ name: "t", burst: 100, perSecond: 25 }, 10, time.now);
    for (let i = 0; i < 100; i += 1) expect(buckets.take("k").allowed).toBe(true);
    expect(buckets.take("k").allowed).toBe(false);
    time.advance(1000);
    let allowed = 0;
    while (buckets.take("k").allowed) allowed += 1;
    expect(allowed).toBe(25);
    time.advance(60_000);
    expect(buckets.take("k").remaining).toBe(99);
  });

  it("reports remaining tokens and seconds until full", () => {
    const time = clock();
    const buckets = new TokenBuckets({ name: "t", burst: 100, perSecond: 25 }, 10, time.now);
    expect(buckets.take("k")).toEqual({ allowed: true, remaining: 99, resetSeconds: 1, retryAfterSeconds: 0 });
    for (let i = 0; i < 49; i += 1) buckets.take("k");
    expect(buckets.take("k")).toMatchObject({ remaining: 49, resetSeconds: 3 });
  });

  it("keeps keys apart, and peek does not take", () => {
    const buckets = new TokenBuckets({ name: "t", burst: 1, perSecond: 1 }, 10, clock().now);
    expect(buckets.take("a").allowed).toBe(true);
    expect(buckets.peek("a")).toBe(false);
    expect(buckets.peek("b")).toBe(true);
    expect(buckets.take("b").allowed).toBe(true);
  });

  it("stays within its bound: full buckets go first, then the least recently used", () => {
    const time = clock();
    const buckets = new TokenBuckets({ name: "t", burst: 2, perSecond: 1 }, 3, time.now);
    buckets.take("old");
    time.advance(5000); // "old" is full again
    buckets.take("a");
    buckets.take("b");
    buckets.take("c");
    expect(buckets.size).toBe(3);
    // "a" is least recently used among the live ones.
    buckets.take("b");
    buckets.take("d");
    expect(buckets.size).toBe(3);
    expect(buckets.take("a").remaining).toBe(1); // forgotten: a fresh bucket
  });

  it("rejects policies that are not positive integers", () => {
    expect(() => new TokenBuckets({ name: "t", burst: 0, perSecond: 1 })).toThrow();
    expect(() => new TokenBuckets({ name: "t", burst: 1, perSecond: 0.5 })).toThrow();
  });
});
