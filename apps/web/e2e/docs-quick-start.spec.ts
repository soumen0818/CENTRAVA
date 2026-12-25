// The documentation's quick start works: a new business follows it with the commands read from the page
// itself (apps/docs/content/docs/quick-start.mdx). Steps 1 and `contracts:build` are the test setup.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { createOrganization, newPerson, signIn, signUp } from "./support/people.js";
import { API_URL } from "./support/ports.js";

const run = promisify(execFile);
const repository = resolve(import.meta.dirname, "../../..");

/** The shell commands under a `## ` heading, one entry per code block. */
async function commandsOf(heading: string): Promise<string[]> {
  const page = await readFile(join(repository, "apps/docs/content/docs/quick-start.mdx"), "utf8");
  const section = page.split(/^## /m).find((part) => part.startsWith(heading));
  const blocks = [...(section ?? "").matchAll(/^```bash\n([\s\S]*?)^```/gm)].map(([, code]) => code ?? "");
  expect(blocks.length, heading).toBeGreaterThan(0);
  return blocks;
}

let stellarHome: string;
test.beforeAll(async () => {
  stellarHome = await mkdtemp(join(tmpdir(), "centrava-docs-e2e-")); // a computer without any keys
});
test.afterAll(() => rm(stellarHome, { recursive: true, force: true }));

test("the documented commands lead to a credited deposit", async ({ page }) => {
  let apiKey = "";
  const shell = async (code: string) => {
    const { stdout } = await run("bash", ["-euo", "pipefail", "-c", code], {
      cwd: repository,
      timeout: 120_000,
      env: { ...process.env, XDG_CONFIG_HOME: stellarHome, CENTRAVA_API_URL: API_URL, CENTRAVA_API_KEY: apiKey },
    });
    return stdout;
  };

  // 2. Create your account
  const person = newPerson();
  await page.goto("/sign-up");
  await signUp(page, person);
  await signIn(page, person);
  const slug = await createOrganization(page, "Docs Reader");

  // 3. Deploy a vault. The page says to continue when the network already has the token contract.
  const [deploy = ""] = await commandsOf("3. Deploy a vault");
  const lines = deploy.trim().split("\n");
  expect(lines[0]).toBe("pnpm contracts:build");
  let vault: string | undefined;
  for (const line of lines.slice(1)) {
    const output = await shell(line).catch((error: { stderr?: string }) => {
      if (line.startsWith("stellar contract asset deploy") && error.stderr?.includes("ExistingValue")) return "";
      throw error;
    });
    vault = /Vault deployed: (C[A-Z2-7]{55})/.exec(output)?.[1];
  }
  await page.getByLabel("Vault address").fill(vault ?? "no vault address was printed");
  await expect(page.getByRole("checkbox", { name: /XLM/ })).toBeChecked();
  await page.getByRole("button", { name: "Add vault" }).click();

  // 4. Create a customer and pay
  await page.getByRole("button", { name: "Create customer and address" }).click();
  await shell(await page.getByRole("region", { name: "Send a test payment" }).innerText());
  await expect(page.getByText("Credited", { exact: true })).toBeVisible({ timeout: 20_000 });

  // 5. Do the same from your code
  await page.goto(`/${slug}/testnet/developers/api-keys`);
  await page.getByRole("button", { name: "Create API key" }).first().click();
  await page.getByLabel("Name").fill("Docs");
  await page.getByLabel(/^Deposit integration/).check();
  await page.getByRole("button", { name: "Create key" }).click();
  apiKey = await page
    .getByRole("dialog")
    .getByText(/^ck_test_/)
    .innerText();
  await page.goto(`/${slug}/testnet/developers/destinations`);
  await page.getByRole("link", { name: "Main vault" }).click();
  const destination = await page.getByText(/^dst_[0-9a-z]+$/).innerText();

  const [connect = "", createCustomer = "", createAddress = "", readDeposits = ""] = await commandsOf("5. Do the same");
  const whoami = connect.split("\n").find((line) => line.startsWith("curl")) ?? "";
  expect(JSON.parse(await shell(whoami))).toMatchObject({ environment: "testnet" });
  const customer = JSON.parse(await shell(createCustomer));
  expect(customer).toMatchObject({ object: "customer", external_ref: "user_8842" });
  const filledIn = createAddress.replace("cus_…", customer.id).replace("dst_…", destination);
  expect(JSON.parse(await shell(filledIn)).address).toMatch(/^W[A-Z2-7]{68}$/);
  expect(JSON.parse(await shell(readDeposits)).data).toMatchObject([{ status: "credited", amount: "10000000" }]);
});
