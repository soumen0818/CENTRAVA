// WCAG 2.2 AA checks for pages with real content (P7-T08): axe in both themes, layout at the widths
// we support, and moving through a page with the keyboard alone.
import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/**
 * Whatever is on screen now, in the light and the dark theme. Stricter than the plan asks: every
 * WCAG violation fails, not only serious and critical ones.
 */
export async function expectAccessible(page: Page, name: string): Promise<void> {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
    const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
    const found = violations.flatMap(({ id, impact, nodes }) =>
      nodes.map((node) => `${id} (${impact}): ${node.target.join(" ")}\n  ${node.failureSummary ?? ""}`),
    );
    expect.soft(found, `${name}, ${colorScheme}`).toEqual([]);
  }
}

/**
 * 1280 px is a usual laptop, 1024 px the narrowest width we support for work. 320 px is what a
 * 1280 px screen leaves at 400 % zoom: there the page itself must not scroll sideways (WCAG 1.4.10),
 * while tables may.
 */
const WIDTHS = [1280, 320, 1024];

/** Opens each page, waits until it has loaded, and checks its layout and its accessibility. */
export async function expectPagesAccessible(page: Page, paths: readonly string[]): Promise<void> {
  const before = page.viewportSize();
  for (const path of paths) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByText(/^Loading /)).toHaveCount(0);
    await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 768 });
      const tooWide = await page.evaluate(
        (tables) =>
          [document.documentElement, ...(tables ? document.querySelectorAll('[data-slot="data-table"]') : [])]
            .filter((element) => element.scrollWidth > element.clientWidth)
            .map((element) => (element === document.documentElement ? "page" : element.textContent.slice(0, 60))),
        width >= 1024,
      );
      expect.soft(tooWide, `${path} at ${width} px`).toEqual([]);
    }
    await expectAccessible(page, path);
  }
  if (before) await page.setViewportSize(before);
}

/** The page of the first record in a list. */
export async function firstRecord(page: Page, list: string): Promise<string> {
  await page.goto(list);
  const href = await page.locator("tbody a").first().getAttribute("href");
  if (href === null) throw new Error(`${list} has no records`);
  return href;
}

/**
 * What has the keyboard focus must be on screen, not covered by something else, and visibly marked
 * (WCAG 2.4.7 and 2.4.11). Returns what is wrong, or null.
 */
function focusProblem(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const element = document.activeElement;
    if (element === null || element === document.body) return null;
    const name = `${element.tagName} "${(element.getAttribute("aria-label") ?? element.textContent ?? "").slice(0, 40)}"`;
    // A visually hidden radio button is marked on its label.
    const hidden = element.getBoundingClientRect().width <= 1;
    const shown = hidden ? (element.closest("label") ?? element) : element;
    const style = getComputedStyle(shown);
    if (style.outlineStyle === "none" || Number.parseFloat(style.outlineWidth) < 2) return `${name} has no focus ring`;
    const box = shown.getBoundingClientRect();
    if (box.width <= 1) return `${name} is focused but invisible`;
    const x = Math.min(Math.max(box.left + box.width / 2, 0), innerWidth - 1);
    const y = Math.min(Math.max(box.top + box.height / 2, 0), innerHeight - 1);
    const top = document.elementFromPoint(x, y);
    return top !== null && (shown.contains(top) || top.contains(shown)) ? null : `${name} is covered while focused`;
  });
}

/** Presses Tab until `target` has the focus, checking every stop on the way. */
export async function tabTo(page: Page, target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  for (let presses = 0; presses < 80; presses++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
    expect.soft(await focusProblem(page)).toBeNull();
  }
  throw new Error(`Tab never reached ${target}`);
}
