import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MARK_LOWER, MARK_UPPER } from "./geometry.js";
import { Logo, LogoMark } from "./logo.js";

// Paths, not URL objects: under jsdom the global URL class is not Node's.
const apps = fileURLToPath(import.meta.url).replace(/packages\/ui\/.*$/, "apps");
const exported = `${apps}/web/public/brand`;

describe("the mark", () => {
  it("is hidden from screen readers beside the name, and named where it stands alone", () => {
    expect(renderToStaticMarkup(<Logo />)).toMatch(/aria-hidden="true".*Centrava/);
    expect(renderToStaticMarkup(<LogoMark label="Centrava" />)).toContain('role="img" aria-label="Centrava"');
  });

  it("uses one colour when asked to", () => {
    expect(renderToStaticMarkup(<LogoMark variant="mono" />).match(/fill="currentColor"/g)).toHaveLength(2);
  });

  it.each([
    ...readdirSync(exported).flatMap((name) => (name.endsWith(".svg") ? [`${exported}/${name}`] : [])),
    `${apps}/web/app/icon.svg`,
    `${apps}/docs/app/icon.svg`,
  ])("has the same shape in %s", (file) => {
    const svg = readFileSync(file, "utf8");
    expect(svg).toContain(MARK_UPPER);
    expect(svg).toContain(MARK_LOWER);
  });
});
