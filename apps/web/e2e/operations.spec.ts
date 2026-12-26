// P7-T05, P8-T05: the operations pages against real records. One organization receives a payment to a
// customer's address and one that names nobody, and withdraws once, all on the local network. The
// tests then read those records in the dashboard. They share one signed-in browser context.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { BrowserContext, Page } from "@playwright/test";
import { expectAccessible, expectPagesAccessible, firstRecord } from "./support/accessibility.js";
import { createOrganization, fromStack, newPerson, signIn, signUp } from "./support/people.js";
import { WEB_URL } from "./support/ports.js";
import { expect, test } from "./support/test.js";

const run = promisify(execFile);
const CUSTOMER = "user_8842";

test.describe.configure({ mode: "serial" });

let context: BrowserContext;
let page: Page;
let base: string;
let customerUrl: string;

async function api<T>(method: "get" | "post" | "put", path: string, data?: object): Promise<T> {
  const response = await page.request[method](`/api/v1/${path}`, {
    headers: {
      Origin: WEB_URL,
      "Centrava-Environment": "testnet",
      ...(path === "deposit-addresses" ? { "Idempotency-Key": crypto.randomUUID() } : {}),
    },
    ...(data ? { data } : {}),
  });
  expect(response.ok(), `${method} ${path}: ${await response.text()}`).toBe(true);
  return (await response.json()) as T;
}

/** Calls a contract as `e2e-admin`: payer, vault admin and vault operator in one (play money). */
async function invoke(contract: string, ...args: string[]) {
  await run(
    "stellar",
    ["contract", "invoke", "--id", contract, "--source-account", "e2e-admin", "--network", "local", "--", ...args],
    { timeout: 120_000, env: { ...process.env, XDG_CONFIG_HOME: fromStack("E2E_STELLAR_HOME") } },
  );
}

test.beforeAll(async ({ browser }) => {
  context = await browser.newContext();
  page = await context.newPage();
  const person = newPerson();
  await page.goto("/sign-up");
  await signUp(page, person);
  await signIn(page, person);
  base = `/${await createOrganization(page, "Gamma Exchange")}/testnet`;
});

test.afterAll(() => context.close());

test("every page explains itself while it is empty", async () => {
  for (const [path, message] of [
    ["overview", "Nothing has happened yet"],
    ["deposits", "No deposits yet"],
    ["customers", "No customers yet"],
    ["balances", "No balances yet"],
    ["outflows", "No outflows yet"],
    ["reconciliation", "No reconciliations yet"],
    ["exceptions", "Nothing needs attention"],
  ] as const) {
    await page.goto(`${base}/${path}`);
    await expect(page.getByText(message)).toBeVisible();
  }
});

test("a customer gets a deposit address with a QR code", async () => {
  const vault = fromStack("E2E_OPERATIONS_VAULT");
  const destination = await api<{ id: string }>("post", "destinations", { address: vault, label: "Main vault" });
  const assets = await api<{ data: { id: string; symbol: string; contract_id: string }[] }>("get", "assets");
  const xlm = assets.data.find((asset) => asset.symbol === "XLM");
  if (xlm === undefined) throw new Error("the seed has no XLM");
  await api("put", `destinations/${destination.id}/assets/${xlm.id}`);

  await page.goto(`${base}/customers`);
  await page.getByRole("button", { name: "Create customer" }).click();
  await page.getByLabel("Your ID for the customer").fill(CUSTOMER);
  await page.getByLabel("Label (optional)").fill("Gold account");
  await page.getByRole("dialog").getByRole("button", { name: "Create customer" }).click();
  await expect(page.getByRole("heading", { name: CUSTOMER })).toBeVisible();
  await expect(page.getByText("Gold account")).toBeVisible();
  customerUrl = page.url();

  await page.getByRole("button", { name: "Create deposit address" }).click();
  await page.getByRole("button", { name: "Show QR code" }).click();
  await expect(page.getByRole("img", { name: "QR code of the deposit address" })).toBeVisible();
  await page.keyboard.press("Escape");

  // The money: to the customer's address, to the vault itself (names nobody), and out again.
  const id = customerUrl.split("/").at(-1);
  const { data } = await api<{ data: { address: string }[] }>("get", `deposit-addresses?customer=${id}`);
  const pay = (to: string, amount: string) =>
    invoke(xlm.contract_id, "transfer", "--from", "e2e-admin", "--to", to, "--amount", amount);
  await pay(data[0]?.address ?? "", "1250000000");
  await pay(vault, "5");
  await invoke(
    vault,
    ...[
      "withdraw",
      "--operator",
      "e2e-admin",
      "--token",
      xlm.contract_id,
      "--to",
      "e2e-admin",
      "--amount",
      "250000000",
    ],
  );
  // The customer's page is still open: the deposit appears by itself.
  await expect(page.getByRole("table", { name: "Deposits" }).getByText("Credited")).toBeVisible({ timeout: 30_000 });
});

test("the customer's page shows what they are owed", async () => {
  await page.goto(customerUrl);
  await expect(page.getByRole("table", { name: "Balances" })).toContainText("125.0000000 XLM");
});

test("the deposit list is filtered through the URL", async () => {
  await page.goto(`${base}/deposits`);
  const rows = page.getByRole("table", { name: "Deposits" }).locator("tbody tr");
  await expect(rows).toHaveCount(2);

  await page.getByLabel("Status").selectOption("unmatched");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/\/deposits\?status=unmatched$/);
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("0.0000005 XLM");
  await page.goBack();
  await expect(rows).toHaveCount(2);

  // By the business's own customer ID; the link then works for a colleague too.
  await page.getByLabel("Customer (your ID)").fill("nobody");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page.getByText("No customer has the ID “nobody”.")).toBeVisible();
  await page.getByLabel("Customer (your ID)").fill(CUSTOMER);
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/\/deposits\?customer=cus_/);
  await page.reload();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("125 XLM");
  await expect(page.getByLabel("Customer (your ID)")).toHaveValue(CUSTOMER);

  await page.goto(`${base}/deposits?status=nonsense`);
  await expect(page.getByText(/ignored: status/)).toBeVisible();
});

test("a deposit shows its history, owner, ledger entry and evidence", async () => {
  await page.goto(`${base}/deposits?status=credited`);
  await page.getByRole("table", { name: "Deposits" }).locator("tbody a").first().click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("125.0000000 XLM");
  await expect(page.getByRole("list", { name: "Deposit history" })).toContainText("Not yet reconciled");
  await expect(page.getByRole("link", { name: CUSTOMER })).toBeVisible();
  await expect(page.getByRole("table", { name: "Ledger postings" })).toContainText("Owed to customer");
  await expect(page.getByText("Debits and credits are equal")).toBeVisible();
  await expect(page.getByText("no webhook endpoint listens")).toBeVisible();
  await page.getByText(/Raw event/).click();
  await expect(page.getByText("Topic 1")).toBeVisible();
});

test("an unmatched deposit says why, and links to its exception", async () => {
  await page.goto(`${base}/deposits?status=unmatched`);
  await page.getByRole("table", { name: "Deposits" }).locator("tbody a").first().click();
  await expect(page.getByText(/named no customer/)).toBeVisible();
  await expect(page.getByText("Held in suspense")).toBeVisible();
  await expect(page.getByRole("link", { name: /could not be attributed/ })).toBeVisible();
});

test("an outflow is recorded with its ledger entry", async () => {
  await page.goto(`${base}/outflows`);
  const table = page.getByRole("table", { name: "Outflows" });
  await expect(table).toContainText("25 XLM");
  await table.locator("tbody a").first().click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("25.0000000 XLM");
  await expect(page.getByText("Not explained yet")).toBeVisible();
  await expect(page.getByRole("table", { name: "Ledger postings" })).toContainText("Unexplained outflows");
});

test("balances add up: deposits in, minus outflows", async () => {
  await page.goto(`${base}/balances`);
  const row = page.getByRole("table", { name: "Balances" }).locator("tbody tr");
  await expect(row).toContainText("Main vault");
  await expect(row.getByRole("cell")).toHaveText(["XLM", "100.0000005 XLM", "0.0000005 XLM", "25.0000000 XLM"]);
});

test("the overview totals the period", async () => {
  await page.goto(`${base}/overview`);
  await expect(page.getByText("125 XLM").first()).toBeVisible();
  await expect(page.getByRole("table", { name: "Recent activity" }).locator("tbody tr")).toHaveCount(3);
  await page.getByRole("link", { name: "24 hours" }).click();
  await expect(page).toHaveURL(/period=24h$/);
  await expect(page.getByText("Last 24 hours").first()).toBeVisible();
  await expect(page.getByRole("link", { name: /Exceptions 1 open/ })).toBeVisible();
});

test("tables fit 1024 px before the destinations' names are known", async () => {
  // Also what someone who may not read destinations always sees: IDs in place of names.
  const held = /\/v1\/destinations(\?|$)/;
  await page.route(held, () => undefined); // never answered
  await page.setViewportSize({ width: 1024, height: 768 });
  for (const list of ["overview", "deposits", "balances", "outflows"]) {
    await page.goto(`${base}/${list}`);
    await expect(page.getByRole("link", { name: /^dst_/ }).first()).toBeVisible();
    const tooWide = await page
      .locator('[data-slot="data-table"]')
      .evaluateAll((tables) => tables.map((table) => table.scrollWidth - table.clientWidth));
    expect(tooWide, list).toEqual(tooWide.map(() => 0));
  }
  await page.unroute(held);
  await page.setViewportSize({ width: 1280, height: 720 });
});

test("on a phone, no table hides its amounts or statuses off-screen", async () => {
  await page.setViewportSize({ width: 375, height: 812 });
  const expectTablesToFit = async () => {
    await expect(page.getByRole("table").first()).toBeVisible();
    const hidden = await page
      .locator('[data-slot="data-table"]')
      .evaluateAll((tables) => tables.map((table) => table.scrollWidth - table.clientWidth));
    expect(hidden, page.url()).toEqual(hidden.map(() => 0));
  };
  for (const list of ["overview", "customers", "balances", "outflows", "deposits"]) {
    await page.goto(`${base}/${list}`);
    await expectTablesToFit();
  }
  await page.getByRole("table", { name: "Deposits" }).locator("tbody a").first().click();
  const postings = page.getByRole("table", { name: "Ledger postings" });
  await expect(postings.getByText("Debit", { exact: true }).last()).toBeVisible();
  await expect(postings.getByText("Credit", { exact: true }).last()).toBeVisible();
  await expectTablesToFit();
  await page.setViewportSize({ width: 1280, height: 720 });
});

test("the pages with records meet WCAG 2.2 AA in both themes, and fit 1024 px", async () => {
  const lists = ["overview", "deposits", "customers", "balances", "outflows"].map((path) => `${base}/${path}`);
  const records = [];
  for (const list of ["deposits", "customers", "outflows"]) records.push(await firstRecord(page, `${base}/${list}`));
  await expectPagesAccessible(page, [...lists, ...records, `${base}/deposits?status=nonsense`]);

  await page.goto(`${base}/customers`);
  await page.getByRole("button", { name: "Create customer" }).first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expectAccessible(page, "create a customer");
});

test("an ID that is not ours does not exist", async () => {
  await page.goto(`${base}/deposits/dep_${"0".repeat(26)}`);
  await expect(page.getByText("This deposit does not exist here")).toBeVisible();
});

test("a disabled address can be replaced", async () => {
  await page.goto(customerUrl);
  await page.getByRole("button", { name: "Disable" }).click();
  await page.getByRole("button", { name: "Disable address" }).click();
  await expect(page.getByText("Disabled", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Create deposit address" })).toBeVisible();
});

/** Starts a run from the page that is open, and waits for its result. */
async function reconcile(result: string) {
  await page.getByRole("button", { name: "Run reconciliation" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Start" }).click();
  await expect(page).toHaveURL(/\/reconciliation\/rec_/);
  await expect(page.getByText(result)).toBeVisible({ timeout: 60_000 });
}

test("a reconciliation started on the balances page matches the network", async () => {
  await page.goto(`${base}/balances`);
  await expect(page.getByText("Not compared with the network yet.")).toBeVisible();
  await reconcile("Everything matches");
  const row = page.getByRole("table", { name: "Balances compared" }).locator("tbody tr");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Main vault");
  await expect(row).toContainText("100.0000005 XLM");
  await expect(page.getByText("These add up exactly.")).toBeVisible();

  await page.goto(`${base}/balances`);
  await expect(page.getByText("Last reconciliation:")).toBeVisible();
  await page.goto(`${base}/overview`);
  await expect(page.getByRole("heading", { name: "Last reconciliation" }).locator("..")).toContainText("Matched");
  // The payments it covered now say so.
  await page.goto(await firstRecord(page, `${base}/deposits?status=credited`));
  await expect(page.getByRole("list", { name: "Deposit history" })).toContainText("Reconciled");
});

test("money that Centrava never recorded is a discrepancy, worked on as an exception", async () => {
  // This vault held 7 XLM before it was added, so the ledger cannot know them.
  const { data } = await api<{ data: { id: string; symbol: string }[] }>("get", "assets");
  const xlm = data.find((asset) => asset.symbol === "XLM");
  const { id } = await api<{ id: string }>("post", "destinations", {
    address: fromStack("E2E_FUNDED_VAULT"),
    label: "Old vault",
  });
  await api("put", `destinations/${id}/assets/${xlm?.id}`);

  await page.goto(`${base}/reconciliation`);
  await reconcile("1 of 2 balances does not match");
  await expect(page.getByText(/The network holds .*7\.0000000 XLM.* more than the ledger records/)).toBeVisible();
  await expect(page.getByText(/did not match in any earlier run/)).toBeVisible();
  await expect(page.getByRole("table", { name: "Balances compared" }).locator("tbody tr")).toHaveCount(2);

  // A second vault does not send a working organization back to its setup.
  const difference = page.url();
  await page.goto(`${base}/overview`);
  await expect(page.getByRole("heading", { name: "Last reconciliation" }).locator("..")).toContainText("Discrepancy");
  await expect(page.getByText(/Finish setting up/)).toHaveCount(0);
  await page.goto(difference);

  await page.getByRole("link", { name: "Work on this difference" }).click();
  await expect(page.getByText(/already held tokens before you added it/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Old vault" }).first()).toBeVisible();
  const history = page.getByRole("list", { name: "Exception history" });
  await page.getByRole("button", { name: "Start investigating" }).click();
  await expect(history).toContainText("Investigating");
  await page.getByRole("button", { name: "Add note" }).click();
  await page.getByLabel("Note", { exact: true }).fill("Checked the first transfers");
  await page.getByRole("button", { name: "Save note" }).click();
  await expect(history).toContainText("Checked the first transfers");
  await page.getByRole("button", { name: "Resolve" }).click();
  await page.getByLabel("What was wrong, and how was it fixed?").fill("The vault held 7 XLM before we added it");
  await page.getByRole("button", { name: "Resolve exception" }).click();
  await expect(history).toContainText("The vault held 7 XLM before we added it");
  await expect(history).toContainText("Test Person");
  await expect(page.getByRole("button", { name: "Resolve" })).toHaveCount(0);
});

test("the queue shows what is left to do, and closed ones on request", async () => {
  await page.goto(`${base}/exceptions`);
  const rows = page.getByRole("table", { name: "Exceptions" }).locator("tbody tr");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Unmatched deposit");
  await page.getByLabel("Status").selectOption("resolved");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/exception_status=resolved$/);
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Reconciliation discrepancy");
  await page.goto(`${base}/exceptions?exception_status=any`);
  await expect(rows).toHaveCount(2);
});

test("reconciliation and exceptions meet WCAG 2.2 AA in both themes, and fit a phone", async () => {
  const lists = [`${base}/reconciliation`, `${base}/exceptions?exception_status=any`];
  const records = [];
  for (const list of lists) records.push(await firstRecord(page, list));
  const unmatched = await firstRecord(page, `${base}/exceptions`);
  await expectPagesAccessible(page, [...lists, ...records, unmatched, `${base}/balances`, `${base}/overview`]);

  await page.setViewportSize({ width: 375, height: 812 });
  for (const path of [...lists, ...records]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0);
    const hidden = await page
      .locator('[data-slot="data-table"]')
      .evaluateAll((tables) => tables.map((table) => table.scrollWidth - table.clientWidth));
    expect(hidden, path).toEqual(hidden.map(() => 0));
  }
  await page.setViewportSize({ width: 1280, height: 720 });

  await page.goto(lists[0] as string);
  await page.getByRole("button", { name: "Run reconciliation" }).click();
  await page.getByRole("radio", { name: "Only these" }).first().check();
  await expect(page.getByRole("checkbox", { name: "Old vault" })).toBeVisible();
  await expectAccessible(page, "run a reconciliation");
  await page.goto(unmatched);
  await page.getByRole("button", { name: "Dismiss" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expectAccessible(page, "dismiss an exception");
});
