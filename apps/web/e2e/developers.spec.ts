// P7-T06: a developer connects their own system. They follow the quick start with the commands it
// shows, receive real webhooks on a server of their own, and read the event log.
import { execFile } from "node:child_process";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import { verifyWebhook } from "@centrava/core/webhooks";
import type { BrowserContext, Page } from "@playwright/test";
import { expectAccessible, expectPagesAccessible, firstRecord } from "./support/accessibility.js";
import { ageSignIns, createOrganization, fromStack, newPerson, type Person, signIn, signUp } from "./support/people.js";
import { API_URL } from "./support/ports.js";
import { expect, test } from "./support/test.js";

const run = promisify(execFile);

test.describe.configure({ mode: "serial" });

let context: BrowserContext;
let page: Page;
let base: string;
let person: Person;
let apiKey = "";
let signingSecret = "";

/** The developer's own server: answers `status` and remembers what it received. */
let receiver: Server;
let answer = 204;
const received: { headers: IncomingHttpHeaders; body: string }[] = [];

test.beforeAll(async ({ browser }) => {
  receiver = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      received.push({ headers: request.headers, body: Buffer.concat(chunks).toString("utf8") });
      response.writeHead(answer).end(answer === 204 ? undefined : "the shop is closed");
    });
  });
  await new Promise<void>((done) => receiver.listen(0, "127.0.0.1", done));

  context = await browser.newContext();
  page = await context.newPage();
  person = newPerson();
  await page.goto("/sign-up");
  await signUp(page, person);
  await signIn(page, person);
  base = `/${await createOrganization(page, "Delta Pay")}/testnet`;
});

test.afterAll(async () => {
  await context.close();
  await new Promise((done) => receiver.close(done));
});

/** Runs the commands of a snippet exactly as the page shows them. */
async function runShown(title: string): Promise<string> {
  const commands = await page.getByRole("region", { name: title }).innerText();
  const { stdout } = await run("bash", ["-euo", "pipefail", "-c", commands], {
    timeout: 120_000,
    env: {
      ...process.env,
      XDG_CONFIG_HOME: fromStack("E2E_STELLAR_HOME"),
      CENTRAVA_API_URL: API_URL,
      CENTRAVA_API_KEY: apiKey,
    },
  });
  return stdout;
}

const ticked = (title: string) => expect(page.getByRole("heading", { name: `${title} (done)` })).toBeVisible();

/** Reads the secret on screen, confirms it is stored, and checks that it is gone for good. */
async function storeSecret(pattern: RegExp): Promise<string> {
  const dialog = page.getByRole("dialog");
  const secret = await dialog.getByText(pattern).innerText();
  await dialog.getByLabel("I have stored it somewhere safe").check();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toBeHidden();
  expect(await page.content()).not.toContain(secret);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(await page.content()).not.toContain(secret);
  return secret;
}

test("an API key is shown once and works", async () => {
  await page.goto(`${base}/developers/quick-start`);
  await page.getByRole("button", { name: "Create API key" }).click();
  await page.getByLabel("Name").fill("Backend");
  await page.getByLabel(/^Full access/).check();
  await page.getByRole("button", { name: "Create key" }).click();
  apiKey = await storeSecret(/^ck_test_/);
  await ticked("Create an API key");

  await expect(page.getByRole("region", { name: "Connect" })).toContainText(API_URL);
  expect(JSON.parse(await runShown("Check the key"))).toMatchObject({ environment: "testnet" });
  await ticked("Make your first request");
});

test("a destination is added, and its assets are managed", async () => {
  await page.goto(`${base}/developers/destinations`);
  await expect(page.getByText("No destinations yet")).toBeVisible();
  await page.getByRole("button", { name: "Add destination" }).click();
  await page.getByText("I do not have a vault yet").click();
  await expect(page.getByRole("region", { name: "Deploy a vault" })).toContainText("stellar:deploy-vault");
  await page.getByLabel("Vault address").fill(fromStack("E2E_DEVELOPERS_VAULT"));
  await page.getByLabel("Name").fill("Shop vault");
  await page.getByRole("button", { name: "Add vault" }).click();
  await expect(page.getByRole("heading", { name: "Shop vault" })).toBeVisible();

  const assets = page.getByRole("table", { name: "Accepted assets" });
  await assets.getByRole("button", { name: "Remove XLM" }).click();
  await page.getByRole("button", { name: "Stop accepting XLM" }).click();
  await expect(page.getByText("payments to this destination create no deposits")).toBeVisible();
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(assets).toContainText("XLM");

  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await page.getByRole("button", { name: "Pause destination" }).click();
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await page.getByRole("button", { name: "Resume destination" }).click();
  await expect(page.getByText("Active", { exact: true })).toBeVisible();
});

test("a test event reaches the developer's server, signed, and shows in the log", async () => {
  await page.goto(`${base}/developers/webhooks`);
  await page.getByRole("button", { name: "Add endpoint" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("URL").fill(`http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hooks`);
  await dialog.getByRole("button", { name: "Add endpoint" }).click();
  const secret = dialog.getByText(/^whsec_/);
  signingSecret = await secret.innerText();
  await dialog.getByLabel("I have stored it somewhere safe").check();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("heading", { name: "Webhook endpoint" })).toBeVisible();
  expect(await page.content()).not.toContain(signingSecret);

  await page.getByRole("button", { name: "Send test event" }).click();
  const log = page.getByRole("table", { name: "Deliveries" });
  await expect(log).toContainText("Test event");
  await expect(log).toContainText("Delivered");
  expect(received).toHaveLength(1);
  verifyReceived(0);
});

function verifyReceived(index: number) {
  const message = received[index];
  if (message === undefined) throw new Error(`message ${index} was not received`);
  return verifyWebhook({ body: message.body, headers: message.headers, secrets: [signingSecret] });
}

test("a refused delivery says why, and is sent again after the fix", async () => {
  answer = 400;
  await page.getByRole("button", { name: "Send test event" }).click();
  const log = page.getByRole("table", { name: "Deliveries" });
  await expect(log.getByText("Failed", { exact: true })).toBeVisible();
  await log.locator("tbody a").first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Answered 400")).toBeVisible();
  await dialog.getByText("What your server answered").click();
  await expect(dialog.getByText("the shop is closed")).toBeVisible();

  answer = 204;
  await dialog.getByRole("button", { name: "Retry now" }).click();
  await expect(dialog.getByText("Answered 204")).toBeVisible();
  // The same event: the receiver can tell that it is a repeat.
  expect(received.at(-1)?.headers["webhook-id"]).toBe(received.at(-2)?.headers["webhook-id"]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page).not.toHaveURL(/delivery=/);
});

test("the quick start is finished with the commands it shows", async () => {
  await page.goto(`${base}/developers/quick-start`);
  await ticked("Hear about deposits with a webhook");
  await runShown("Create a customer");
  await ticked("Create a customer");
  await runShown("Create a deposit address");
  await ticked("Give them a deposit address");
  await page.getByText("Pay it yourself instead").click();
  await runShown("Send a test payment");
  await ticked("Receive a test deposit");
});

test("the event log shows the deposit, what was sent and to whom", async () => {
  await page.goto(`${base}/developers/events?type=deposit.credited`);
  const events = page.getByRole("table", { name: "Events" });
  await expect(events.locator("tbody tr")).toHaveCount(1);
  await events.locator("tbody a").first().click();
  await expect(page.getByRole("heading", { name: "deposit.credited" })).toBeVisible();
  const deliveries = page.getByRole("table", { name: "Webhook deliveries" });
  await expect(deliveries).toContainText("Delivered");
  await expect(page.getByRole("region", { name: "Event as JSON" })).toContainText('"amount": "10000000"');

  const before = received.length;
  await deliveries.locator("tbody a").first().click();
  await page.getByRole("button", { name: "Send again" }).click();
  await expect.poll(() => received.length).toBe(before + 1);
  verifyReceived(before);
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: /^dep_/ }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("1.0000000 XLM");
});

test("a rotated secret signs next to the old one", async () => {
  await page.goto(`${base}/developers/webhooks`);
  await page.getByRole("table", { name: "Webhook endpoints" }).locator("tbody a").first().click();
  await page.getByRole("button", { name: "Rotate secret" }).click();
  await page.getByRole("button", { name: "Make a new secret" }).click();
  const old = signingSecret;
  signingSecret = await storeSecret(/^whsec_/);
  expect(signingSecret).not.toBe(old);
  await expect(page.getByText("The old one also works until")).toBeVisible();
  const before = received.length;
  await page.getByRole("button", { name: "Send test event" }).click();
  await expect.poll(() => received.length).toBe(before + 1);
  verifyReceived(before);
  signingSecret = old;
  verifyReceived(before);
});

test("on a phone, no table hides its amounts or statuses off-screen", async () => {
  await page.setViewportSize({ width: 375, height: 812 });
  for (const list of ["destinations", "api-keys", "webhooks", "events"]) {
    await page.goto(`${base}/developers/${list}`);
    await expect(page.getByRole("table").first()).toBeVisible();
    const hidden = await page
      .locator('[data-slot="data-table"]')
      .evaluateAll((tables) => tables.map((table) => table.scrollWidth - table.clientWidth));
    expect(hidden, list).toEqual(hidden.map(() => 0));
  }
  await page.setViewportSize({ width: 1280, height: 720 });
});

test("the pages with records meet WCAG 2.2 AA in both themes, and fit 1024 px", async () => {
  const lists = ["quick-start", "destinations", "api-keys", "webhooks", "events"].map(
    (path) => `${base}/developers/${path}`,
  );
  const records = [];
  for (const list of ["destinations", "webhooks", "events"]) {
    records.push(await firstRecord(page, `${base}/developers/${list}`));
  }
  await expectPagesAccessible(page, [...lists, ...records]);

  await page.goto(records[1] as string);
  await page.getByRole("table", { name: "Deliveries" }).locator("tbody a").first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expectAccessible(page, "one delivery");
  await page.goto(`${base}/developers/api-keys`);
  await page.getByRole("button", { name: "Create API key" }).click();
  await page.getByLabel(/^Custom/).check();
  await expectAccessible(page, "create an API key");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Revoke Backend" }).click();
  await expectAccessible(page, "revoke an API key");
});

test("an old sign-in cannot make a key until the password is given again", async () => {
  await ageSignIns(person);
  await page.goto(`${base}/developers/api-keys`);
  await page.getByRole("button", { name: "Create API key" }).click();
  await page.getByLabel("Name").fill("Second key");
  await page.getByRole("button", { name: "Create key" }).click();
  await page.getByLabel("Password").fill("not the password");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText("The email or password is not right.")).toBeVisible();
  await page.getByLabel("Password").fill(person.password);
  await page.getByRole("button", { name: "Continue" }).click();
  await storeSecret(/^ck_test_/);
  await expect(page.getByRole("table", { name: "API keys" })).toContainText("Second key");
});

test("a revoked key stops working at once", async () => {
  await page.goto(`${base}/developers/api-keys`);
  await page.getByRole("button", { name: "Revoke Backend" }).click();
  await page.getByRole("alertdialog").getByRole("textbox").fill("Backend");
  await page.getByRole("button", { name: "Revoke key" }).click();
  await expect(page.getByText("Revoked", { exact: true })).toBeVisible();
  const response = await fetch(`${API_URL}/v1/whoami`, { headers: { Authorization: `Bearer ${apiKey}` } });
  expect(response.status).toBe(401);
});
