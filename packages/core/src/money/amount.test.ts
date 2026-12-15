import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isDomainError } from "../errors/domain-error.js";
import {
  formatAmount,
  I128_MAX,
  I128_MIN,
  MAX_DECIMALS,
  parseAmount,
  parseRawAmount,
  type RawAmount,
  rawAmount,
  rawAmountToString,
} from "./amount.js";

const i128 = fc.bigInt(I128_MIN, I128_MAX).map((v) => v as RawAmount);
const decimalsArbitrary = fc.integer({ min: 0, max: MAX_DECIMALS });

function expectInvalidAmount(run: () => unknown): void {
  let error: unknown;
  try {
    run();
  } catch (caught) {
    error = caught;
  }
  expect(isDomainError(error, "invalid_amount")).toBe(true);
}

describe("formatAmount / parseAmount", () => {
  it("round-trips every i128 amount for every allowed number of decimals", () => {
    fc.assert(
      fc.property(i128, decimalsArbitrary, (raw, decimals) => {
        expect(parseAmount(formatAmount(raw, decimals), decimals)).toBe(raw);
      }),
      { numRuns: 2000 },
    );
  });

  it("round-trips the i128 limits", () => {
    for (const raw of [I128_MIN, I128_MAX, 0n, 1n, -1n]) {
      for (let decimals = 0; decimals <= MAX_DECIMALS; decimals++) {
        expect(parseAmount(formatAmount(raw as RawAmount, decimals), decimals)).toBe(raw);
      }
    }
  });

  it.each([
    [10_500_000n, 7, "1.05"],
    [1n, 7, "0.0000001"],
    [-1n, 7, "-0.0000001"],
    [0n, 7, "0"],
    [100n, 2, "1"],
    [123n, 0, "123"],
    [-123n, 0, "-123"],
    [I128_MAX, 0, "170141183460469231731687303715884105727"],
    [I128_MIN, 18, "-170141183460469231731.687303715884105728"],
  ])("formatAmount(%s, %i) = %j", (raw, decimals, text) => {
    expect(formatAmount(raw as RawAmount, decimals)).toBe(text);
  });

  it.each([
    ["1.05", 7, 10_500_000n],
    ["1.0500000", 7, 10_500_000n],
    ["0", 2, 0n],
    ["-0.5", 1, -5n],
    ["42", 0, 42n],
  ])("parseAmount(%j, %i) = %s", (text, decimals, raw) => {
    expect(parseAmount(text, decimals)).toBe(raw);
  });

  it("refuses to round: more fraction digits than the asset has", () => {
    expectInvalidAmount(() => parseAmount("1.123", 2));
    expectInvalidAmount(() => parseAmount("0.00000001", 7));
    expectInvalidAmount(() => parseAmount("1.5", 0));
  });

  it.each(["", " 1", "1 ", "+1", "01", "1.", ".5", "1e5", "1,5", "0x10", "NaN", "Infinity", "--1", "1.2.3", "١"])(
    "rejects the malformed amount %j",
    (text) => {
      expectInvalidAmount(() => parseAmount(text, 7));
    },
  );

  it("rejects amounts outside the i128 range", () => {
    expectInvalidAmount(() => parseAmount("170141183460469231731687303715884105728", 0));
    expectInvalidAmount(() => parseAmount("-170141183460469231731687303715884105729", 0));
    expectInvalidAmount(() => parseAmount("9".repeat(1000), 0));
  });

  it.each([-1, 39, 1.5, Number.NaN])("rejects %s decimals", (decimals) => {
    expectInvalidAmount(() => formatAmount(1n as RawAmount, decimals));
    expectInvalidAmount(() => parseAmount("1", decimals));
  });
});

describe("raw amounts", () => {
  it("round-trip through their canonical string", () => {
    fc.assert(
      fc.property(i128, (raw) => {
        expect(parseRawAmount(rawAmountToString(raw))).toBe(raw);
      }),
    );
  });

  it.each(["", "-0", "01", "1.0", "+5", " 5", "1e3", "abc", "9".repeat(41)])("rejects %j", (text) => {
    expectInvalidAmount(() => parseRawAmount(text));
  });

  it("checks the i128 range", () => {
    expect(rawAmount(I128_MAX)).toBe(I128_MAX);
    expectInvalidAmount(() => rawAmount(I128_MAX + 1n));
    expectInvalidAmount(() => rawAmount(I128_MIN - 1n));
  });
});
