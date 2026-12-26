// P7-T07: an owner protects the organization and manages its people; a member meets the rule.
import type { BrowserContext, Page } from "@playwright/test";
import { expectAccessible, expectPagesAccessible } from "./support/accessibility.js";
import {
  ageSignIns,
  authenticatorCode,
  createOrganization,
  emailedLink,
  newPerson,
  type Person,
  signIn,
  signUp,
  withinLimit,
} from "./support/people.js";
import { expect, test } from "./support/test.js";

test.describe.configure({ mode: "serial" });

const owner = newPerson();
const member = newPerson();
let ownerContext: BrowserContext;
let memberContext: BrowserContext;
let page: Page;
let memberPage: Page;
let base: string;
let setupKey = "";
let backupCode = "";

test.beforeAll(async ({ browser }) => {
  // Six sign-ups and sign-ins, at 3 per 10 seconds.
  test.setTimeout(120_000);
  ownerContext = await browser.newContext();
  memberContext = await browser.newContext();
  page = await ownerContext.newPage();
  memberPage = await memberContext.newPage();
  await page.goto("/sign-up");
  await signUp(page, owner);
  await signIn(page, owner);
  base = `/${await createOrganization(page, "Gamma Trade")}/testnet`;
});

test.afterAll(async () => {
  await ownerContext.close();
  await memberContext.close();
});

const row = (person: Person) => page.getByRole("table", { name: "Members" }).locator("tr", { hasText: person.email });

/** Sets up two-factor from "Your password" to the stored backup codes. */
async function setUpTwoFactor(on: Page, person: Person): Promise<{ key: string; codes: string[] }> {
  await withinLimit(
    on,
    async () => {
      await on.getByLabel("Your password").fill(person.password);
      await on.getByRole("button", { name: "Continue" }).click();
    },
    () => on.getByRole("img", { name: /QR code/ }).waitFor(),
  );
  await on.getByText("I cannot scan it").click();
  await expectAccessible(on, "scan the QR code");
  const key = await on.locator("details code").innerText();
  const codes = on.getByRole("list", { name: "Backup codes" });
  await withinLimit(
    on,
    async () => {
      await on.getByLabel("Code the app shows").fill(authenticatorCode(key));
      await on.getByRole("button", { name: "Turn on", exact: true }).click();
    },
    () => codes.waitFor(),
  );
  const shown = await codes.getByRole("listitem").allInnerTexts();
  await expectAccessible(on, "backup codes");
  await on.getByLabel("I have stored them somewhere safe").check();
  await on.getByRole("button", { name: "Done" }).click();
  return { key, codes: shown };
}

test("the organization is renamed, everywhere", async () => {
  await page.goto(`${base}/settings/organization`);
  await page.getByLabel("Name", { exact: true }).fill("Gamma Exchange");
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(page.getByText("Saved")).toBeVisible();
  await expect(page.getByRole("complementary")).toContainText("Gamma Exchange");
});

test("a person is invited, joins, and gets another role", async () => {
  await page.goto(`${base}/settings/members`);
  await expect(page.getByRole("button", { name: "Leave" })).toHaveAttribute("aria-disabled", "true");
  await page.getByRole("button", { name: "Invite someone" }).click();
  await page.getByLabel("Email").fill(member.email);
  await page.getByLabel(/^Viewer/).check();
  await page.getByRole("button", { name: "Send invitation" }).click();
  await expect(page.getByRole("table", { name: "Pending invitations" })).toContainText(member.email);

  const invitation = await emailedLink(member.email, "/invitations/");
  await expectPagesAccessible(memberPage, [invitation]);
  await memberPage.getByRole("link", { name: "Create an account" }).click();
  await signUp(memberPage, member);
  await signIn(memberPage, member);
  await expect(memberPage.getByRole("button", { name: "Join organization" })).toBeVisible();
  await expectAccessible(memberPage, "join an organization");
  await memberPage.getByRole("button", { name: "Join organization" }).click();
  await expect(memberPage).toHaveURL(/\/overview$/);

  // A viewer sees who is there, but manages nobody and has no audit log.
  await memberPage.goto(`${base}/settings/members`);
  await expect(memberPage.getByRole("table", { name: "Members" })).toContainText(owner.email);
  await expect(memberPage.getByRole("columnheader", { name: "Actions" })).toHaveCount(0);
  await expect(memberPage.getByRole("link", { name: "Audit log" })).toHaveCount(0);
  await memberPage.goto(`${base}/settings/audit-log`);
  await expect(memberPage.getByText("Your role cannot open this page")).toBeVisible();

  await page.reload();
  await expect(page.getByText("Nobody is waiting to join.")).toBeVisible();
  await row(member)
    .getByRole("button", { name: /^Change role/ })
    .click();
  await page.getByLabel(/^Admin/).check();
  await page.getByRole("button", { name: "Save role" }).click();
  await expect(row(member)).toContainText("Admin");

  // The new role works on the next page the person opens, but it does not reach owners.
  await memberPage.reload();
  await expect(memberPage.getByRole("table", { name: "Audit log" })).toContainText("Changed a member's role");
  await memberPage.goto(`${base}/settings/members`);
  await expect(memberPage.getByRole("button", { name: /^Change role/ }).first()).toBeVisible();
  const ownerRow = memberPage.getByRole("table", { name: "Members" }).locator("tr", { hasText: owner.email });
  await expect(ownerRow.getByRole("button", { name: /^Remove/ })).toHaveAttribute("aria-disabled", "true");
});

test("two-factor authentication is turned on, then required for everyone", async () => {
  await page.goto(`${base}/settings/security`);
  const requireIt = page.getByRole("button", { name: "Require it for everyone" });
  await expect(requireIt).toHaveAttribute("aria-disabled", "true");
  await page.getByRole("button", { name: "Turn on two-factor" }).click();
  const setup = await setUpTwoFactor(page, owner);
  setupKey = setup.key;
  backupCode = setup.codes[0] as string;
  await expect(page.getByRole("button", { name: "Turn off" })).toBeVisible();

  await expect(page.getByText("1 member does not have it yet.")).toBeVisible();
  await requireIt.click();
  await page.getByRole("button", { name: "Require two-factor" }).click();
  await expect(page.getByRole("button", { name: "Stop requiring it" })).toBeVisible();
});

test("a member without two-factor sets it up on the way in", async () => {
  await memberPage.goto(`${base}/overview`);
  await expect(memberPage.getByRole("heading", { name: "Turn on two-factor authentication" })).toBeVisible();
  await expect(memberPage.getByRole("navigation")).toHaveCount(0);
  await expectAccessible(memberPage, "two-factor required");
  await setUpTwoFactor(memberPage, member);
  await expect(memberPage.getByRole("heading", { name: "Overview" })).toBeVisible();
});

test("an old sign-in shows its sessions only after password and code, and ends the others", async ({ browser }) => {
  // A second browser, signed in with a backup code.
  const otherContext = await browser.newContext();
  const other = await otherContext.newPage();
  await other.goto("/sign-in");
  await other.getByLabel("Email").fill(owner.email);
  await other.getByLabel("Password", { exact: true }).fill(owner.password);
  await withinLimit(
    other,
    () => other.getByRole("button", { name: "Sign in" }).click(),
    () => other.getByRole("button", { name: "Use a backup code instead" }).waitFor(),
  );
  await other.getByRole("button", { name: "Use a backup code instead" }).click();
  await other.getByLabel("Backup code").fill(backupCode);
  await withinLimit(
    other,
    () => other.getByRole("button", { name: "Verify" }).click(),
    () => other.waitForURL((url) => url.pathname !== "/sign-in"),
  );

  await ageSignIns(owner);
  await page.goto(`${base}/settings/security`);
  await page.getByRole("button", { name: "Show my sessions" }).click();
  await page.getByLabel("Password", { exact: true }).fill(owner.password);
  await withinLimit(
    page,
    () => page.getByRole("button", { name: "Continue" }).click(),
    () => page.getByLabel("Code from your authenticator app").waitFor(),
  );
  const sessions = page.getByRole("table", { name: "Sessions" });
  await withinLimit(
    page,
    async () => {
      await page.getByLabel("Code from your authenticator app").fill(authenticatorCode(setupKey, Date.now() + 30_000));
      await page.getByRole("button", { name: "Continue" }).click();
    },
    () => sessions.waitFor(),
  );
  await expect(sessions.locator("tbody tr").first()).toContainText("This browser");

  await page.getByRole("button", { name: "Sign out all others" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Sign out all others" }).click();
  await expect(sessions.locator("tbody tr")).toHaveCount(1);
  await other.goto(`${base}/overview`);
  await expect(other).toHaveURL(/\/sign-in/);
  await otherContext.close();
});

test("the password is changed", async () => {
  await page.goto(`${base}/settings/security`);
  await page.getByLabel("Current password").fill("not the password");
  await page.getByLabel("New password").fill(`${owner.password} changed`);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText("The password is not right.")).toBeVisible();
  await page.getByLabel("Current password").fill(owner.password);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText("Your password is changed")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("table", { name: "Sessions" })).toBeVisible();
});

test("the audit log has it all, and is filtered through the URL", async () => {
  await page.goto(`${base}/settings/audit-log`);
  const log = page.getByRole("table", { name: "Audit log" });
  for (const action of [
    "Changed the organization's settings",
    "Invited someone",
    "Joined the organization",
    "Changed a member's role",
    "Turned on two-factor authentication",
    "Signed out a session",
  ]) {
    await expect(log.getByText(action).first(), action).toBeVisible();
  }
  await page.getByLabel("What", { exact: true }).selectOption("member.role_changed");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/action=member\.role_changed/);
  await expect(log.locator("tbody tr")).toHaveCount(1);
  await log.getByText("Details").click();
  await expect(log).toContainText("viewer");
  await expect(log).toContainText("whole organization");
});

test("on a phone, no settings table hides anything off-screen", async () => {
  await page.setViewportSize({ width: 375, height: 812 });
  for (const path of ["members", "security", "audit-log"]) {
    await page.goto(`${base}/settings/${path}`);
    await expect(page.getByRole("table").first()).toBeVisible();
    const hidden = await page
      .locator('[data-slot="data-table"]')
      .evaluateAll((tables) => tables.map((table) => table.scrollWidth - table.clientWidth));
    expect(hidden, path).toEqual(hidden.map(() => 0));
  }
  await page.setViewportSize({ width: 1280, height: 720 });
});

test("the settings pages meet WCAG 2.2 AA in both themes, and fit 1024 px", async () => {
  await expectPagesAccessible(
    page,
    ["organization", "members", "security", "audit-log"].map((path) => `${base}/settings/${path}`),
  );
  await page.getByText("Details").first().click();
  await expectAccessible(page, "an audit entry's details");
  await page.goto(`${base}/settings/members`);
  await page.getByRole("button", { name: "Invite someone" }).click();
  await expectAccessible(page, "invite someone");
});

test("a removed member loses access at once", async () => {
  await page.goto(`${base}/settings/members`);
  await row(member)
    .getByRole("button", { name: /^Remove/ })
    .click();
  await page.getByRole("button", { name: "Remove member" }).click();
  // The table is hidden from assistive technology (and from this test) while the dialog is open.
  await expect(page.getByRole("alertdialog")).toBeHidden();
  await expect(row(member)).toHaveCount(0);
  await memberPage.goto(`${base}/overview`);
  await expect(memberPage.getByRole("heading", { name: "Overview" })).toHaveCount(0);
  await expect(memberPage.getByText(/not found|does not exist/i).first()).toBeVisible();
});
