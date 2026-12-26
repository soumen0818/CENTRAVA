import { createOrganization, emailedLink, newPerson, signIn, signUp } from "./support/people.js";
import { WEB_URL } from "./support/ports.js";
import { expect, test } from "./support/test.js";

test("a forgotten password is replaced through the emailed link, which works once", async ({ page }) => {
  const person = newPerson();
  await page.goto("/sign-up");
  await signUp(page, person);

  await page.getByRole("link", { name: "Forgot password?" }).click();
  // Both pages have an "Email" field: wait for the new page before typing.
  await expect(page.getByRole("heading", { name: "Reset your password" })).toBeVisible();
  await page.getByLabel("Email").fill(person.email);
  await page.getByRole("button", { name: "Email me a reset link" }).click();
  await expect(page.getByText("Check your email")).toBeVisible();

  const link = await emailedLink(person.email, "/reset-password/");
  await page.goto(link);
  const password = `${person.password} changed`;
  await page.getByLabel("New password").fill(password);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText("Your password is changed")).toBeVisible();
  await signIn(page, { ...person, password });
  await expect(page).toHaveURL(/\/onboarding\/organization$/);

  await page.goto(link);
  await expect(page.getByRole("heading", { name: "This link no longer works" })).toBeVisible();
});

test("an invited person signs up through the invitation and joins; nobody else can open it", async ({ browser }) => {
  const owner = newPerson();
  const invitee = newPerson();
  const ownerPage = await (await browser.newContext()).newPage();
  await ownerPage.goto("/sign-up");
  await signUp(ownerPage, owner);
  await signIn(ownerPage, owner);
  const slug = await createOrganization(ownerPage, "Beta Payments");
  await ownerPage.goto(`/${slug}/testnet/settings/members`);
  await ownerPage.getByRole("button", { name: "Invite someone" }).click();
  await ownerPage.getByLabel("Email").fill(invitee.email);
  await ownerPage.getByLabel(/^Viewer/).check();
  await ownerPage.getByRole("button", { name: "Send invitation" }).click();
  await expect(ownerPage.getByRole("table", { name: "Pending invitations" })).toContainText(invitee.email);
  const link = await emailedLink(invitee.email, "/invitations/");

  await ownerPage.goto(link);
  await expect(ownerPage.getByRole("heading", { name: "This invitation cannot be opened" })).toBeVisible();

  // No account yet: sign-in → sign-up → email → sign-in all remember the invitation.
  const page = await (await browser.newContext()).newPage();
  await page.goto(link);
  await page.getByRole("link", { name: "Create an account" }).click();
  await signUp(page, invitee);
  await signIn(page, invitee);
  await expect(page.getByRole("heading", { name: "Join Beta Payments" })).toBeVisible();
  await page.getByRole("button", { name: "Join organization" }).click();
  await expect(page).toHaveURL(new RegExp(`/${slug}/testnet/overview$`));

  // A viewer sees the setup but cannot change it.
  await page.getByRole("link", { name: "Continue setup" }).click();
  await expect(page.getByText("Your role cannot do this step")).toBeVisible();
});

test("a password typed before the page's scripts have loaded never ends up in the URL", async ({ browser }) => {
  const page = await (await browser.newContext({ javaScriptEnabled: false })).newPage();
  for (const [path, button] of [
    ["/sign-in", "Sign in"],
    ["/sign-up", "Create account"],
  ] as const) {
    await page.goto(path);
    for (const field of await page.locator("input[required]").all()) {
      const type = await field.getAttribute("type");
      if (type === "checkbox") await field.check();
      else await field.fill(type === "email" ? "person@example.test" : "test only password");
    }
    const [request] = await Promise.all([
      page.waitForRequest((candidate) => candidate.isNavigationRequest()),
      page.getByRole("button", { name: button }).click(),
    ]);
    expect(request.method()).toBe("POST");
    expect(request.url()).toBe(`${WEB_URL}${path}`);
    await expect(page.getByRole("button", { name: button })).toBeVisible();
  }
});
