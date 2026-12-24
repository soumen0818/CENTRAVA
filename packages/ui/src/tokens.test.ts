import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AA_NON_TEXT, AA_TEXT, contrastRatio } from "./contrast.js";
import {
  BUTTON_PAIRS,
  type ColorToken,
  colorTokens,
  STATUS_TINT_PAIRS,
  SURFACE_TOKENS,
  TEXT_ON_TINT_TOKENS,
  TEXT_TOKENS,
  THEME_NAMES,
  TINT_TOKENS,
  UI_TOKENS,
} from "./tokens.js";

// A path, not a URL object: under jsdom the global URL class is not Node's.
const css = readFileSync(fileURLToPath(import.meta.url).replace(/tokens\.test\.ts$/, "theme.css"), "utf8");

/** Custom properties declared in the first rule whose selector list ends with `selector`. */
function declaredColors(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  expect(start, `rule ${selector} in theme.css`).toBeGreaterThan(-1);
  const body = css.slice(start, css.indexOf("}", start));
  const out: Record<string, string> = {};
  for (const [, name, value] of body.matchAll(/--([a-z-]+):\s*(#[0-9A-Fa-f]{6});/g)) {
    if (name && value) out[name] = value.toUpperCase();
  }
  return out;
}

describe.each(THEME_NAMES)("%s theme", (theme) => {
  const t = colorTokens[theme];
  const ratio = (fg: ColorToken, bg: ColorToken) => contrastRatio(t[fg], t[bg]);

  it("theme.css declares exactly the colours in tokens.ts", () => {
    expect(declaredColors(`[data-theme="${theme}"]`)).toEqual(t);
  });

  it.each(TEXT_TOKENS.flatMap((fg) => SURFACE_TOKENS.map((bg) => [fg, bg] as const)))(
    "text %s on %s reaches 4.5:1",
    (fg, bg) => {
      expect(ratio(fg, bg)).toBeGreaterThanOrEqual(AA_TEXT);
    },
  );

  it.each(UI_TOKENS.flatMap((fg) => SURFACE_TOKENS.map((bg) => [fg, bg] as const)))(
    "control/accent %s on %s reaches 3:1",
    (fg, bg) => {
      expect(ratio(fg, bg)).toBeGreaterThanOrEqual(AA_NON_TEXT);
    },
  );

  it.each(TEXT_ON_TINT_TOKENS.flatMap((fg) => TINT_TOKENS.map((bg) => [fg, bg] as const)))(
    "alert text %s on %s reaches 4.5:1",
    (fg, bg) => {
      expect(ratio(fg, bg)).toBeGreaterThanOrEqual(AA_TEXT);
    },
  );

  it.each([...STATUS_TINT_PAIRS, ...BUTTON_PAIRS])("%s on %s reaches 4.5:1", (fg, bg) => {
    expect(ratio(fg, bg)).toBeGreaterThanOrEqual(AA_TEXT);
  });
});

describe("light theme is the CSS default", () => {
  it("applies the light tokens when no data-theme is set", () => {
    expect(css).toMatch(/:root,\s*\[data-theme="light"\] \{/);
  });
});

describe("documented ratios (design-system §3)", () => {
  // Spot-checks of numbers quoted in docs/design/design-system.md, so the doc stays truthful.
  it.each([
    ["light", "text-primary", "bg-surface", 14.07],
    ["light", "text-secondary", "bg-elevated", 4.97],
    ["light", "border-strong", "bg-surface", 3.46],
    ["light", "warning-text", "warning-tint", 4.63],
    ["dark", "text-primary", "bg-surface", 14.24],
    ["dark", "danger-text", "bg-elevated", 4.99],
    ["dark", "border-strong", "bg-elevated", 3.11],
  ] as const)("%s %s on %s is %d:1", (theme, fg, bg, expected) => {
    expect(contrastRatio(colorTokens[theme][fg], colorTokens[theme][bg])).toBeCloseTo(expected, 2);
  });
});
