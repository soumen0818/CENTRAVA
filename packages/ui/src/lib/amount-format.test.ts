import { describe, expect, it } from "vitest";
import { amountParts, amountText } from "./amount-format.js";

const text = (raw: string, decimals: number, trim: boolean) => amountText(amountParts(raw, decimals, { trim }));

describe("amountParts", () => {
  it("shows every decimal in full precision and drops only trailing zeros when trimmed", () => {
    expect(text("1250000000", 7, false)).toBe("125.0000000");
    expect(text("1250000000", 7, true)).toBe("125");
    expect(text("1250000001", 7, true)).toBe("125.0000001");
    expect(text("1", 7, false)).toBe("0.0000001");
  });

  it("groups thousands without touching the fraction", () => {
    expect(text("12345678901234567", 7, false)).toBe("1,234,567,890.1234567");
    expect(text("999", 0, false)).toBe("999");
    expect(text("1000", 0, false)).toBe("1,000");
  });

  it("uses a real minus sign and keeps the exact value parseable", () => {
    const parts = amountParts("-12500000000000", 7, { trim: true });
    expect(amountText(parts)).toBe("\u22121,250,000");
    expect(parts.exact).toBe("-1250000.0000000");
    expect(parts.raw).toBe("-12500000000000");
  });

  it("handles the full i128 range exactly (no floats)", () => {
    const max = (2n ** 127n - 1n).toString();
    const parts = amountParts(max, 7, { trim: false });
    expect(parts.exact.replace(".", "")).toBe(max);
    const min = (-(2n ** 127n)).toString();
    expect(amountParts(min, 0, { trim: false }).exact).toBe(min);
  });

  it("rejects anything that is not an integer string", () => {
    for (const bad of ["1.5", "1e9", "", " 1", "0x10", "NaN"]) {
      expect(() => amountParts(bad, 7, { trim: false })).toThrow();
    }
  });
});
