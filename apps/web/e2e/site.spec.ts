import { expectAccessible, expectPagesAccessible } from "./support/accessibility.js";
import { createOrganization, newPerson, signIn, signUp } from "./support/people.js";
import { expect, test } from "./support/test.js";

const PAGES = ["/", "/product", "/developers", "/security", "/about", "/terms", "/privacy"];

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
    if (/^(https:|mailto:)/.test(link)) continue; // other sites are not asked from a test
    const [path = "", id] = link.split("#");
    if (path !== "") expect.soft((await request.get(path)).status(), link).toBe(200);
    if (id !== undefined && path !== "") {
      await page.goto(path);
      await expect.soft(page.locator(`#${id}`), link).toHaveCount(1);
    }
  }
});

test("the documentation is a part of the website: /docs, with its search, and back", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  page.on("pageerror", (error) => problems.push(error.message));
  await page.goto("/");
  await page.getByRole("banner").getByRole("link", { name: "Documentation" }).click();
  await expect(page).toHaveURL(/\/docs$/);
  await expect(page.getByRole("heading", { name: "Introduction", level: 1 })).toBeVisible();
  await page.getByRole("link", { name: "Quick start" }).first().click();
  await expect(page).toHaveURL(/\/docs\/quick-start$/);
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder("Search").fill("unmatched");
  await page.getByRole("dialog").getByText("Handling unmatched deposits").first().click();
  await expect(page).toHaveURL(/\/docs\/guides\/unmatched-deposits/);
  await page.getByRole("link", { name: "Back to the website" }).first().click();
  await expect(page).toHaveURL(/3100\/$/);
  expect(problems).toEqual([]);
});

test("nobody gets an account without accepting the terms", async ({ page }) => {
  await page.goto("/sign-up");
  await page.getByLabel("Your name").fill("Test Person");
  await page.getByLabel("Work email").fill(newPerson().email);
  await page.getByLabel("Password", { exact: true }).fill("a long enough password");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("checkbox", { name: /Terms of Service/ })).toBeFocused();
  await expect(page.getByText("Check your email")).toBeHidden();
  const terms = page.context().waitForEvent("page");
  await page
    .getByRole("main")
    .getByRole("link", { name: /Terms of Service/ })
    .click();
  await expect((await terms).getByRole("heading", { name: "Terms of Service", level: 1 })).toBeVisible();
  await expect(page.getByLabel("Your name")).toHaveValue("Test Person");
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

test("every page forbids framing and foreign scripts, and the documentation too", async ({ request }) => {
  for (const path of ["/", "/sign-in", "/docs", "/no-such-page.html"]) {
    const headers = (await request.get(path)).headers();
    expect(headers["content-security-policy"], path).toContain("frame-ancestors 'none'");
    expect(headers["content-security-policy"], path).toContain("object-src 'none'");
    expect(headers["x-frame-options"], path).toBe("DENY");
    expect(headers["x-content-type-options"], path).toBe("nosniff");
    expect(headers["strict-transport-security"], path).toMatch(/max-age=31536000/);
    expect(headers["x-powered-by"], path).toBeUndefined();
  }
  expect((await request.get("/")).headers()["content-security-policy"]).not.toMatch(/script-src[^;]*unsafe/);
});
