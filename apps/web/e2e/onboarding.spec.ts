// P7-T04 acceptance: from sign-up to a credited deposit on the local network, only through the
// dashboard. The payment too: "Send test deposit" makes a real one on the local network (P9-T04). The
// commands the page offers instead are run by developers.spec.ts.

import { createOrganization, fromStack, newPerson, signIn, signUp } from "./support/people.js";
import { expect, test } from "./support/test.js";

test("a new business goes from sign-up to its first credited deposit", async ({ page }) => {
  const person = newPerson();
  await page.goto("/sign-up");
  await signUp(page, person);
  await signIn(page, person);
  const slug = await createOrganization(page, "Acme Exchange & Co.");
  expect(slug).toBe("acme-exchange-co");
  await expect(page.getByTestId("environment-banner")).toBeVisible();

  // 1. The vault. A deposit address is refused with an explanation, without asking the network.
  await page.getByLabel("Vault address").fill(`W${"A".repeat(68)}`);
  await page.getByRole("button", { name: "Add vault" }).click();
  await expect(page.getByText("This is a deposit address (W…)")).toBeVisible();
  await page.getByLabel("Vault address").fill(fromStack("E2E_VAULT"));
  await page.getByRole("button", { name: "Add vault" }).click();
  await expect(page.getByText(/accepts XLM/)).toBeVisible();

  // 2. The customer and their address.
  await page.getByLabel("Your ID for the customer").fill("user_8842");
  await page.getByRole("button", { name: "Create customer and address" }).click();
  await expect(page.getByText("Waiting for the payment")).toBeVisible();

  // Progress is read from the API: a reload continues, and the overview offers to.
  await page.goto(`/${slug}/testnet/overview`);
  await expect(page.getByText("2 of 3 steps done")).toBeVisible();
  await page.getByRole("link", { name: "Continue setup" }).click();

  // 3. The payment.
  await page.getByRole("button", { name: "Send test deposit" }).click();
  await expect(page.getByText("Making a test account with free XLM")).toBeVisible();

  // The open page changes by itself: no reload.
  await expect(page.getByText("Setup is complete")).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText("1.0000000 XLM")).toBeVisible();
  await expect(page.getByText("Credited", { exact: true })).toBeVisible();
  await expect(page.getByText("Matched to customer user_8842")).toBeVisible();

  await expect(page.getByText("Indexer up to date")).toBeVisible({ timeout: 30_000 });

  // The customer's page sends more of them, and its own lists follow.
  await page.goto(`/${slug}/testnet/customers`);
  await page.getByRole("link", { name: "user_8842" }).click();
  await page.getByRole("button", { name: "Send test deposit" }).click();
  await expect(page.getByText("1 XLM was credited to this customer.")).toBeVisible({ timeout: 45_000 });
  await expect(page.getByRole("table", { name: "Deposits" }).locator("tbody tr")).toHaveCount(2);
  await expect(page.getByRole("table", { name: "Balances" })).toContainText("2.0000000 XLM");
  await page.goto(`/${slug}/testnet/onboarding`);

  // Nothing is left to set up.
  await page.getByRole("link", { name: "Go to overview" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Continue setup" })).toHaveCount(0);
});
