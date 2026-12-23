import { describe, expect, it } from "vitest";
import { ApiError } from "./api-error.js";
import { parseIdempotencyKey, requestFingerprint } from "./idempotency.js";

function rejects(header: string | string[]) {
  let caught: unknown;
  try {
    parseIdempotencyKey(header);
  } catch (error) {
    caught = error;
  }
  expect(caught, JSON.stringify(header)).toBeInstanceOf(ApiError);
  expect((caught as ApiError).code).toBe("invalid_request");
}

describe("parseIdempotencyKey", () => {
  it("reads the draft's structured-field string, with its escapes", () => {
    expect(parseIdempotencyKey('"8e03978e-40d5-43e8-bc93-6894a57f9324"')).toBe("8e03978e-40d5-43e8-bc93-6894a57f9324");
    expect(parseIdempotencyKey('"order 42"')).toBe("order 42");
    expect(parseIdempotencyKey('"a\\"b\\\\c"')).toBe('a"b\\c');
    expect(parseIdempotencyKey('  "padded"  ')).toBe("padded");
  });

  it("accepts the bare form many clients send", () => {
    expect(parseIdempotencyKey("8e03978e-40d5-43e8-bc93-6894a57f9324")).toBe("8e03978e-40d5-43e8-bc93-6894a57f9324");
  });

  it("is undefined when the header is absent", () => {
    expect(parseIdempotencyKey(undefined)).toBeUndefined();
  });

  it("refuses empty, too long, unescaped, non-ASCII and repeated values", () => {
    for (const header of [
      '""',
      "",
      `"${"k".repeat(256)}"`,
      "k".repeat(256),
      '"unterminated',
      '"a"b"',
      '"bad\\escape"',
      '"tab\tinside"',
      '"café"',
      "two words",
      "a,b",
      ["one", "two"],
    ]) {
      rejects(header);
    }
    expect(parseIdempotencyKey(`"${"k".repeat(255)}"`)).toHaveLength(255);
  });
});

describe("requestFingerprint", () => {
  const print = (body: unknown, path = "/v1/things", query: unknown = {}) =>
    Buffer.from(requestFingerprint("POST", path, query, body)).toString("hex");

  it("is 32 bytes and ignores JSON key order", () => {
    expect(requestFingerprint("POST", "/v1/things", {}, {})).toHaveLength(32);
    expect(print({ a: 1, b: { c: [1, 2], d: "x" } })).toBe(print({ b: { d: "x", c: [1, 2] }, a: 1 }));
  });

  it("changes with the body, the path, the query or the method", () => {
    const base = print({ a: 1 });
    expect(print({ a: 2 })).not.toBe(base);
    expect(print({ a: "1" })).not.toBe(base);
    expect(print({ a: 1, b: null })).not.toBe(base);
    expect(print({ a: 1 }, "/v1/other")).not.toBe(base);
    expect(print({ a: 1 }, "/v1/things", { x: "1" })).not.toBe(base);
    expect(Buffer.from(requestFingerprint("PUT", "/v1/things", {}, { a: 1 })).toString("hex")).not.toBe(base);
    // Array order is meaningful.
    expect(print([1, 2])).not.toBe(print([2, 1]));
  });

  it("treats a missing body like no body", () => {
    expect(print(undefined)).toBe(print(null));
  });
});
