import { describe, expect, it } from "vitest";
import { contrastRatio, parseHex, relativeLuminance } from "./contrast.js";

describe("contrast", () => {
  it("matches the WCAG reference points", () => {
    expect(relativeLuminance("#000000")).toBe(0);
    expect(relativeLuminance("#FFFFFF")).toBe(1);
    expect(contrastRatio("#000000", "#FFFFFF")).toBe(21);
    expect(contrastRatio("#777777", "#777777")).toBe(1);
  });

  it("is symmetric and agrees with published values", () => {
    // #767676 on white is the well-known lightest grey that passes AA (4.54:1).
    expect(contrastRatio("#767676", "#FFFFFF")).toBeCloseTo(4.54, 2);
    expect(contrastRatio("#FFFFFF", "#767676")).toBe(contrastRatio("#767676", "#FFFFFF"));
  });

  it("refuses colours it cannot measure exactly", () => {
    for (const bad of ["#FFF", "FFFFFF", "#FFFFFF80", "rgb(0,0,0)", "#GGGGGG", ""]) {
      expect(() => parseHex(bad)).toThrow(/#RRGGBB/);
    }
  });
});
