// examples/merchant-node works against the real system: set up in the dashboard as its README says, paid
// with the README's own commands, told by signed webhooks, and not confused by a repeated one.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { createOrganization, fromStack, newPerson, signIn, signUp } from "./support/people.js";
import { API_URL } from "./support/ports.js";
import { expect, test } from "./support/test.js";

const run = promisify(execFile);
const example = resolve(import.meta.dirname, "../../../examples/merchant-node");

let folder: string;
let shop: ChildProcess | undefined;
test.beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "centrava-shop-e2e-"));
});
test.afterAll(async () => {
  if (shop !== undefined && shop.exitCode === null) {
    shop.kill("SIGTERM");
    await once(shop, "exit");
  }
  await rm(folder, { recursive: true, force: true });
});

/** Not 3200, so the test can run next to the example itself. */
async function freePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  server.close();
  await once(server, "close");
  if (address === null || typeof address === "string") throw new Error("no port");
  return address.port;
}

async function paymentCommands(address: string): Promise<string> {
  const readme = await readFile(join(example, "README.md"), "utf8");
  const commands = /^### 4\. Pay\n[\s\S]*?^```bash\n([\s\S]*?)^```/m.exec(readme)?.[1];
  expect(commands).toContain("--to W… ");
  return (commands as string).replace("W…", address);
}

async function expectUsable(page: Page): Promise<void> {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    expect((await new AxeBuilder({ page }).analyze()).violations.map(({ id }) => id)).toEqual([]);
  }
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.setViewportSize({ width: 1280, height: 720 });
}

test("the example shop gives an address, shows the payment, and handles a repeated webhook once", async ({
  page,
  context,
}) => {
  const port = await freePort();
  const shopUrl = `http://127.0.0.1:${port}`;

  // The dashboard: an API key, a vault and a webhook endpoint.
  const person = newPerson();
  await page.goto("/sign-up");
  await signUp(page, person);
  await signIn(page, person);
  const base = `/${await createOrganization(page, "Example Shop")}/testnet/developers`;

  await page.goto(`${base}/destinations`);
  await page.getByRole("button", { name: "Add destination" }).click();
  await page.getByLabel("Vault address").fill(fromStack("E2E_SHOP_VAULT"));
  await page.getByRole("button", { name: "Add vault" }).click();
  const destination = await page.getByText(/^dst_[0-9a-z]+$/).innerText();

  await page.goto(`${base}/api-keys`);
  await page.getByRole("button", { name: "Create API key" }).first().click();
  await page.getByLabel("Name").fill("Shop");
  await page.getByLabel(/^Deposit integration/).check();
  await page.getByRole("button", { name: "Create key" }).click();
  const apiKey = await page
    .getByRole("dialog")
    .getByText(/^ck_test_/)
    .innerText();

  await page.goto(`${base}/webhooks`);
  await page.getByRole("button", { name: "Add endpoint" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("URL").fill(`${shopUrl}/webhooks/centrava`);
  await dialog.getByRole("button", { name: "Add endpoint" }).click();
  const webhookSecret = await dialog.getByText(/^whsec_/).innerText();
  await dialog.getByLabel("I have stored it somewhere safe").check();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("heading", { name: "Webhook endpoint" })).toBeVisible();

  // The shop, as `pnpm start` runs it.
  shop = spawn(process.execPath, ["src/main.ts"], {
    cwd: example,
    env: {
      PATH: process.env["PATH"],
      CENTRAVA_API_URL: API_URL,
      CENTRAVA_API_KEY: apiKey,
      CENTRAVA_DESTINATION: destination,
      CENTRAVA_WEBHOOK_SECRET: webhookSecret,
      PORT: String(port),
      DATABASE_FILE: join(folder, "shop.db"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  for (const stream of [shop.stdout, shop.stderr]) stream?.on("data", (chunk) => (output += chunk));
  await expect.poll(() => output).toContain("The shop is open");

  const shopPage = await context.newPage();
  await shopPage.goto(shopUrl);
  await shopPage.getByLabel("Name").fill("Asha <b>");
  await shopPage.getByRole("button", { name: "Add user" }).click();
  await shopPage.getByRole("button", { name: "Get a deposit address" }).click();
  const address = await shopPage.getByText(/^W[A-Z2-7]{68}$/).innerText();
  await expect(shopPage.getByText("Nothing yet.")).toBeVisible();

  await run("bash", ["-euo", "pipefail", "-c", await paymentCommands(address)], {
    timeout: 120_000,
    env: { ...process.env, XDG_CONFIG_HOME: folder }, // a computer without any keys
  });

  // The page changes by itself: the balance from the ledger, the payment from the webhook.
  await expect(shopPage.getByText("2.5 XLM", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(shopPage.getByText(/^2\.5 XLM at /)).toBeVisible({ timeout: 30_000 });
  await expectUsable(shopPage);

  // The same event once more, from the dashboard.
  await page.reload();
  const log = page.getByRole("table", { name: "Deliveries" });
  await log.locator("tbody a").first().click();
  await page.getByRole("button", { name: "Send again" }).click();
  await shopPage.getByRole("link", { name: "All users" }).click();
  await expect(shopPage.getByText("2 times, handled once")).toBeVisible();
  await expectUsable(shopPage);
  await shopPage.getByRole("link", { name: "Asha <b>" }).click();
  await expect(shopPage.getByText(/^2\.5 XLM at /)).toHaveCount(1);

  expect(output).not.toContain(apiKey);
  expect(output).not.toContain(webhookSecret);
});
