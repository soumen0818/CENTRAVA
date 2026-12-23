import { describe, expect, it } from "vitest";
import { createRateLimitStore } from "./rate-limit-store.js";

const rule = { window: 10, max: 3 };

describe("createRateLimitStore", () => {
  it("allows `max` requests per window, then reports when to retry", async () => {
    let now = 1_000_000;
    const store = createRateLimitStore({ now: () => now });
    for (let i = 0; i < 3; i++)
      expect(await store.consume("ip|/sign-in/email", rule)).toEqual({ allowed: true, retryAfter: null });
    now += 2_500;
    expect(await store.consume("ip|/sign-in/email", rule)).toEqual({ allowed: false, retryAfter: 8 });
    // A different key has its own window.
    expect((await store.consume("other|/sign-in/email", rule)).allowed).toBe(true);
  });

  it("starts a new window once the old one has ended", async () => {
    let now = 0;
    const store = createRateLimitStore({ now: () => now });
    for (let i = 0; i < 3; i++) await store.consume("k", rule);
    expect((await store.consume("k", rule)).allowed).toBe(false);
    now += 10_000;
    expect((await store.consume("k", rule)).allowed).toBe(true);
  });

  it("keeps instances independent", async () => {
    const a = createRateLimitStore();
    const b = createRateLimitStore();
    for (let i = 0; i < 3; i++) await a.consume("k", rule);
    expect((await a.consume("k", rule)).allowed).toBe(false);
    expect((await b.consume("k", rule)).allowed).toBe(true);
  });

  it("stays bounded: expired windows go first, then the oldest live ones", async () => {
    let now = 0;
    const store = createRateLimitStore({ maxKeys: 2, now: () => now });
    for (let i = 0; i < 3; i++) await store.consume("old", rule);
    now += 20_000; // "old" has expired
    for (let i = 0; i < 3; i++) await store.consume("a", rule);
    await store.consume("b", rule); // evicts expired "old", not "a"
    expect((await store.consume("a", rule)).allowed).toBe(false);
    await store.consume("c", rule); // full of live windows: evicts the oldest ("a")
    expect((await store.consume("a", rule)).allowed).toBe(true);
  });
});
