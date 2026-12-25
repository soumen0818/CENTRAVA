import { readFileSync } from "node:fs";
import { type ColorToken, colorTokens, type ThemeName } from "@centrava/ui";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

/** Every `--color-fd-…: #…; /* token *\/` in the rule. */
function values(selector: string): [name: string, value: string, token: string][] {
  const start = css.indexOf(`\n${selector} {`);
  expect(start).toBeGreaterThan(-1);
  const rule = css.slice(start, css.indexOf("}", start));
  return [...rule.matchAll(/(--color-fd-[a-z-]+): (#[0-9a-f]{6}); \/\* ([a-z-]+) \*\//g)].map(
    ([, name = "", value = "", token = ""]) => [name, value, token],
  );
}

describe("the site's colours are the design tokens", () => {
  it.each<[string, ThemeName, number]>([
    [":root", "light", 16],
    [".dark", "dark", 16],
    [".dark #nd-sidebar", "dark", 3],
  ])("%s", (selector, theme, count) => {
    const found = values(selector);
    expect(found).toHaveLength(count);
    for (const [name, value, token] of found) {
      const key = (token in colorTokens[theme] ? token : `bg-${token}`) as ColorToken;
      expect(value, name).toBe(colorTokens[theme][key].toLowerCase());
    }
  });
});
