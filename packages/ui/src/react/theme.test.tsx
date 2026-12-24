import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { themeInitScript } from "../theme-preference.js";
import { ThemeScript, ThemeSwitcher } from "./index.js";

describe("ThemeScript", () => {
  it("inlines the init script unescaped, with the CSP nonce", () => {
    const html = renderToStaticMarkup(<ThemeScript nonce="abc123" />);
    expect(html).toBe(`<script nonce="abc123">${themeInitScript}</script>`);
  });

  it("omits the nonce attribute when there is none", () => {
    expect(renderToStaticMarkup(<ThemeScript />)).not.toContain("nonce");
  });
});

describe("ThemeSwitcher", () => {
  it("renders an accessible radio group with nothing selected on the server", () => {
    const html = renderToStaticMarkup(<ThemeSwitcher />);
    expect(html).toContain("<fieldset");
    expect(html).toContain('<legend class="sr-only">Theme</legend>');
    for (const value of ["light", "dark", "system"]) {
      expect(html).toContain(`type="radio"`);
      expect(html).toContain(`value="${value}"`);
    }
    expect(html.match(/type="radio"/g)).toHaveLength(3);
    expect(html).not.toMatch(/\schecked(="")?[\s/>]/);
    // One shared name, so the browser's arrow-key navigation works across the three options.
    const names = new Set([...html.matchAll(/name="([^"]+)"/g)].map((m) => m[1]));
    expect(names.size).toBe(1);
  });
});
