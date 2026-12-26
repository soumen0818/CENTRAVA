// P7-T08: the dashboard without a mouse, and the pages the other tests do not check: signed out,
// before the first record, and the shell's own menus. Pages with records are checked where the
// records are made (operations, developers and settings).
import type { BrowserContext, Page } from "@playwright/test";
import { expectAccessible, expectPagesAccessible, tabTo } from "./support/accessibility.js";
import { createOrganization, newPerson, signIn, signUp } from "./support/people.js";
import { expect, test } from "./support/test.js";

test.describe.configure({ mode: "serial" });

const person = newPerson();
let context: BrowserContext;
let page: Page;
let base: string;

test.beforeAll(async ({ browser }) => {
  context = await browser.newContext();
  page = await context.newPage();
});

test.afterAll(() => context.close());

test("signed out: every page meets WCAG 2.2 AA in both themes", async () => {
  await expectPagesAccessible(page, [
    "/sign-in",
    "/sign-up",
    "/forgot-password",
    "/reset-password",
    "/no-such-page/a/b",
  ]);
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill("nobody@example.test");
  await page.getByLabel("Password", { exact: true }).fill("not the password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert").first()).toBeVisible();
  await expectAccessible(page, "a refused sign-in");
});

test("the first steps meet WCAG 2.2 AA in both themes", async () => {
  await page.goto("/sign-up");
  await signUp(page, person);
  await signIn(page, person);
  await expectPagesAccessible(page, ["/onboarding/organization"]);
  base = `/${await createOrganization(page, "Kappa Pay")}/testnet`;
  await expectPagesAccessible(
    page,
    ["onboarding", "overview", "deposits", "customers", "reconciliation", "exceptions", "developers/webhooks"].map(
      (path) => `${base}/${path}`,
    ),
  );
});

test("the shell's menus meet WCAG 2.2 AA in both themes", async () => {
  await page.goto(`${base}/deposits`);
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expectAccessible(page, "command menu");
  await page.keyboard.press("Escape");
  for (const name of [/Switch organization/, /Switch environment/, "Account"]) {
    await page.getByRole("button", { name }).click();
    await expect(page.getByRole("menu")).toBeVisible();
    await expectAccessible(page, `menu ${name}`);
    await page.keyboard.press("Escape");
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await page.getByRole("button", { name: "Open menu" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expectAccessible(page, "menu on a phone");
  await page.setViewportSize({ width: 1024, height: 768 });
});

test("without a mouse: sign in, skip the menu, and jump to a page", async ({ browser }) => {
  const other = await (await browser.newContext()).newPage();
  await other.goto("/sign-in");
  await tabTo(other, other.getByLabel("Email"));
  await other.keyboard.type(person.email);
  await tabTo(other, other.getByLabel("Password", { exact: true }));
  await other.keyboard.type(person.password);
  await other.keyboard.press("Enter");
  await expect(other.getByRole("heading", { level: 1 })).toHaveText("Overview");
  await other.context().close();

  await page.goto(`${base}/overview`);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();

  await page.keyboard.press("Control+k");
  await page.keyboard.type("customers");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Customers");
});

test("without a mouse: create a customer, and focus comes back from a dialog", async () => {
  const open = page.getByRole("button", { name: "Create customer" }).first();
  await tabTo(page, open);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();

  await page.keyboard.press("Enter");
  await tabTo(page, page.getByLabel("Your ID for the customer"));
  await page.keyboard.type("user_keyboard");
  await page.keyboard.press("Enter");
  await expect(page.getByText("user_keyboard").first()).toBeVisible();
});

test("without a mouse: make an API key, store it, and revoke it", async () => {
  await page.goto(`${base}/developers/api-keys`);
  await tabTo(page, page.getByRole("button", { name: "Create API key" }).first());
  await page.keyboard.press("Enter");
  await tabTo(page, page.getByLabel("Name", { exact: true }));
  await page.keyboard.type("Keyboard key");
  await tabTo(page, page.getByRole("radio", { checked: true }));
  await page.keyboard.press("ArrowDown");
  await tabTo(page, page.getByRole("button", { name: "Create key" }));
  await page.keyboard.press("Enter");
  await tabTo(page, page.getByLabel("I have stored it somewhere safe"));
  await expectAccessible(page, "a secret shown once");
  await page.keyboard.press("Space");
  await tabTo(page, page.getByRole("button", { name: "Done" }));
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeHidden();

  await tabTo(page, page.getByRole("button", { name: "Revoke Keyboard key" }));
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("alertdialog");
  await tabTo(page, dialog.getByRole("textbox"));
  await page.keyboard.type("Keyboard key");
  await tabTo(page, dialog.getByRole("button", { name: "Revoke key" }));
  await page.keyboard.press("Enter");
  await expect(page.getByText("Revoked", { exact: true })).toBeVisible();
});

test("without a mouse: change the theme and filter a list", async () => {
  await page.goto(`${base}/deposits`);
  await tabTo(page, page.getByRole("radio", { name: "System" }));
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await tabTo(page, page.getByLabel("Status", { exact: true }));
  await page.keyboard.type("Cred");
  await tabTo(page, page.getByRole("button", { name: "Apply filters" }));
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/status=credited/);
});
