// P7-T04 acceptance: from sign-up to a credited deposit on the local network, only through the
// dashboard, except for the payment itself: that is made by running the commands the page shows.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { createOrganization, fromStack, newPerson, signIn, signUp } from "./support/people.js";

const run = promisify(execFile);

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

  // 3. The payment, exactly as shown on the page.
  const commands = await page.getByRole("region", { name: "Send a test payment" }).innerText();
  expect(commands).toMatch(/--to W[A-Z2-7]{68} --amount 10000000$/);
  await run("bash", ["-euo", "pipefail", "-c", commands], {
    timeout: 120_000,
    env: { ...process.env, XDG_CONFIG_HOME: fromStack("E2E_STELLAR_HOME") },
  });

  // The open page changes by itself: no reload.
  await expect(page.getByText("Setup is complete")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("1.0000000 XLM")).toBeVisible();
  await expect(page.getByText("Credited", { exact: true })).toBeVisible();
  await expect(page.getByText("Matched to customer user_8842")).toBeVisible();

  await expect(page.getByText("Indexer up to date")).toBeVisible({ timeout: 30_000 });

  // Nothing is left to set up.
  await page.getByRole("link", { name: "Go to overview" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Continue setup" })).toHaveCount(0);
});
