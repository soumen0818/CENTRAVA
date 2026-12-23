import { describe, expect, it } from "vitest";
import { generateApiKey, hashApiKey, hashesMatch, parseApiKey } from "./api-key-format.js";

describe("API key format", () => {
  it("generates keys that parse back, with the environment in the prefix", () => {
    for (const environment of ["testnet", "mainnet"] as const) {
      const generated = generateApiKey(environment);
      expect(generated.key).toMatch(/^ck_(test|live)_[0-9A-Za-z]{8}_[0-9A-Za-z]{49}$/);
      expect(generated.prefix).toBe(generated.key.slice(0, 16));
      expect(generated.last4).toBe(generated.key.slice(-4));
      expect(parseApiKey(generated.key)).toEqual({ key: generated.key, prefix: generated.prefix, environment });
    }
    expect(generateApiKey("mainnet").prefix).toMatch(/^ck_live_/);
    expect(generateApiKey("testnet").prefix).toMatch(/^ck_test_/);
  });

  it("never repeats", () => {
    const keys = new Set(Array.from({ length: 200 }, () => generateApiKey("testnet").key));
    expect(keys.size).toBe(200);
  });

  it("rejects a key with any character changed (checksum), and malformed values", () => {
    const { key } = generateApiKey("testnet");
    const last = key.at(-10) === "a" ? "b" : "a";
    expect(parseApiKey(`${key.slice(0, -10)}${last}${key.slice(-9)}`)).toBeUndefined();
    // Changing the environment invalidates the checksum too: a test key cannot become a live key.
    expect(parseApiKey(key.replace("ck_test_", "ck_live_"))).toBeUndefined();
    for (const value of [
      "",
      "ck_test_",
      `${key} `,
      `Bearer ${key}`,
      key.slice(0, -1),
      `${key}x`,
      key.replace(/_/g, "-"),
    ]) {
      expect(parseApiKey(value), value).toBeUndefined();
    }
  });

  it("hashes with the pepper (HMAC-SHA256) and compares in constant time", () => {
    const { key } = generateApiKey("testnet");
    const hash = hashApiKey(key, "pepper-one");
    expect(hash).toHaveLength(32);
    expect(hashesMatch(hashApiKey(key, "pepper-one"), hash)).toBe(true);
    expect(hashesMatch(hashApiKey(key, "pepper-two"), hash)).toBe(false);
    expect(hashesMatch(hashApiKey(`${key}x`, "pepper-one"), hash)).toBe(false);
    expect(hashesMatch(hash, hash.subarray(0, 31))).toBe(false);
  });
});
