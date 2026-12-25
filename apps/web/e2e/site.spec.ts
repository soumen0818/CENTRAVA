import { expect, test } from "@playwright/test";
import { expectAccessible, expectPagesAccessible } from "./support/accessibility.js";
import { createOrganization, newPerson, signIn, signUp } from "./support/people.js";

const PAGES = ["/", "/product", "/developers", "/security", "/about"];

test("the website is open to everyone, fits every width and meets WCAG 2.2 AA in both themes", async ({ page }) => {
  // Without the drawing-in animation: axe would measure half-transparent text.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expectPagesAccessible(page, PAGES);
});

test("every link and picture on the website leads somewhere", async ({ page, request }) => {
  const links = new Set<string>();
  for (const path of PAGES) {
    await page.goto(path);
    for (const link of await page.locator("a[href]").all()) links.add((await link.getAttribute("href")) ?? "");
    for (const picture of await page.locator("picture > *").all()) {
      links.add((await picture.getAttribute("srcset")) ?? (await picture.getAttribute("src")) ?? "");
    }
  }
  for (const link of links) {
    if (link.startsWith("https://")) continue; // other sites are not asked from a test
    const [path = "", id] = link.split("#");
    if (path !== "") expect.soft((await request.get(path)).status(), link).toBe(200);
    if (id !== undefined && path !== "") {
      await page.goto(path);
      await expect.soft(page.locator(`#${id}`), link).toHaveCount(1);
    }
  }
});

test("on a phone, the menu opens, names the page and closes after a choice", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/product");
  await page.getByRole("button", { name: "Open menu" }).click();
  const menu = page.getByRole("dialog");
  await expect(menu.getByRole("link", { name: "Product" })).toHaveAttribute("aria-current", "page");
  await expectAccessible(page, "website menu on a phone");
  await menu.getByRole("link", { name: "About" }).click();
  await expect(page).toHaveURL(/\/about$/);
  await expect(menu).toBeHidden();
});

test("a theme chosen in the dashboard stays there: the website and sign-in follow the system", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  const html = page.locator("html");
  const person = newPerson();
  await page.goto("/");
  await page.getByRole("banner").getByRole("link", { name: "Create account" }).click();
  await expect(page.getByRole("group", { name: "Theme" })).toHaveCount(0);
  await signUp(page, person);
  await signIn(page, person);
  const slug = await createOrganization(page, "Sigma Pay");
  await page.goto(`/${slug}/testnet/overview`);
  await page.getByRole("radio", { name: "Dark" }).check({ force: true });
  await expect(html).toHaveAttribute("data-theme", "dark");

  await page.goto("/");
  await expect(html).toHaveAttribute("data-theme", "light");
  await expect(page.getByRole("group", { name: "Theme" })).toHaveCount(0);
  // Back without a full page load: the choice counts again.
  await page.getByRole("banner").getByRole("link", { name: "Open dashboard" }).click();
  await expect(page).toHaveURL(new RegExp(`/${slug}/testnet/overview$`));
  await expect(html).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(html).toHaveAttribute("data-theme", "dark");
});
