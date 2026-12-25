import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { formatAmount, parseAmount } from "./index.js";

const MAX = 2n ** 127n - 1n;

describe("money", () => {
  it.each([
    ["1250000000", 7, "125"],
    ["5", 7, "0.0000005"],
    ["-5", 7, "-0.0000005"],
    ["0", 7, "0"],
    ["123", 0, "123"],
    [String(MAX), 0, String(MAX)],
    ["9007199254740993", 7, "900719925.4740993"], // 2^53 + 1: a number would lose the last digit
  ])("%s with %i decimals is %s", (raw, decimals, display) => {
    expect(formatAmount(raw, decimals)).toBe(display);
    expect(formatAmount(BigInt(raw), decimals)).toBe(display);
    expect(parseAmount(display, decimals)).toBe(raw);
  });

  it("is exact for every 128-bit amount", () => {
    fc.assert(
      fc.property(fc.bigInt(-MAX - 1n, MAX), fc.integer({ min: 0, max: 38 }), (raw, decimals) => {
        expect(parseAmount(formatAmount(raw, decimals), decimals)).toBe(String(raw));
      }),
      { numRuns: 2000 },
    );
  });

  it("refuses to round", () => {
    expect(() => parseAmount("0.00000001", 7)).toThrow(RangeError);
    expect(() => parseAmount("1.5", 0)).toThrow(RangeError);
  });

  it("refuses numbers and anything that is not a plain amount", () => {
    expect(() => formatAmount(125 as unknown as string, 7)).toThrow(TypeError);
    expect(() => parseAmount(12.5 as unknown as string, 7)).toThrow(TypeError);
    for (const text of ["", " 1", "1 ", "+1", "01", "1.", ".5", "1e5", "1,5", "0x10", "NaN", "9".repeat(1000)]) {
      expect(() => parseAmount(text, 7), text).toThrow(TypeError);
      expect(() => formatAmount(text, 7), text).toThrow(TypeError);
    }
    expect(() => formatAmount("1.5", 7)).toThrow(TypeError);
    expect(() => formatAmount(MAX + 1n, 7)).toThrow(RangeError);
    for (const decimals of [-1, 39, 1.5, Number.NaN]) expect(() => formatAmount("1", decimals)).toThrow(RangeError);
  });
});
