// The product film: a new business from its first visit to books that match the blockchain, on the real
// system with a private Stellar network. Nothing is staged: each scene checks what it shows, so a broken
// promise stops the recording. Waits and secrets are cut out. Afterwards the same organization is
// photographed for the README, on a desktop and on a phone.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { closePool, createPool } from "@centrava/db/testing";
import { formatAmount } from "@centrava/sdk";
import { muxedContractStrategy } from "@centrava/stellar";
import { devices } from "@playwright/test";
import { emailedLink, fromStack } from "../support/people.js";
import { API_URL, INDEXER_URL, WEB_URL } from "../support/ports.js";
import { expect, test } from "../support/test.js";
import { Film } from "./film.js";

const run = promisify(execFile);
const repository = resolve(import.meta.dirname, "../../../..");
const output = join(repository, "demo-output");

const started: ChildProcess[] = [];
test.afterAll(async () => {
  for (const child of started) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    const exited = new Promise((done) => child.once("exit", done));
    child.kill("SIGTERM");
    await exited;
  }
});

async function stellar(...args: string[]): Promise<string> {
  const env = { ...process.env, XDG_CONFIG_HOME: fromStack("E2E_STELLAR_HOME") };
  return (await run("stellar", args, { timeout: 120_000, env })).stdout;
}

const invoke = (contract: string, ...args: string[]) =>
  stellar(
    ...["contract", "invoke", "--id", contract, "--source-account", "e2e-admin", "--network", "local", "--"],
    ...args,
  );

/** Customers of the example business, with what they pay in XLM. */
const CUSTOMERS = [
  ["user_1042", "Asha Rao", "480"],
  ["user_1077", "Liam Novak", "125.5"],
  ["user_1103", "Sofia Marques", "1200"],
  ["user_1118", "Kenji Watanabe", "75.25"],
  ["user_1126", "Amara Obi", "310"],
  ["user_1131", "Noah Berg", "42.8"],
] as const;
const stroops = (xlm: string) => String(Math.round(Number(xlm) * 100) * 100_000);

test("the product film", async ({ page, browser }) => {
  const film = await Film.create(page, join(output, "film"));
  const indexer = JSON.parse(fromStack("E2E_INDEXER")) as { pid: number; env: Record<string, string> };
  const pool = createPool({ url: indexer.env["DATABASE_URL_SYSTEM"] ?? "", applicationName: "film", max: 1 });
  const vault = fromStack("E2E_OPERATIONS_VAULT");
  const session = async <T>(method: "get" | "post" | "put", path: string, data?: object): Promise<T> => {
    const response = await page.request[method](`/api/v1/${path}`, {
      headers: { Origin: WEB_URL, "Centrava-Environment": "testnet" },
      ...(data ? { data } : {}),
    });
    expect(response.ok(), `${method} ${path}: ${await response.text()}`).toBe(true);
    return (await response.json()) as T;
  };
  const nav = (name: string) => page.getByRole("navigation").getByRole("link", { name, exact: true }).first();

  // ------------------------------------------------------------------ the question
  film.card(
    "title",
    "Every deposit: found, matched, recorded and proven.",
    ["Deposit infrastructure for Stellar"],
    5_200,
  );
  film.card("chapter", "10,000 customers pay into one vault. Whose money is this?", [], 4_200);

  // ------------------------------------------------------------------ website, account
  await page.goto("/");
  await film.roll();
  await film.say("Open source, on Stellar. Each customer gets an address of their own.", "Meet Centrava");
  await film.hold(3_900);
  await film.scroll(page.getByRole("heading", { level: 1 }), 900, 2_600);
  await film.hold(2_550);
  await film.endScene();
  await page.goto("/sign-up");
  await film.roll();
  await film.say("A business creates its account.", "1. Sign up");
  const person = { email: "maya@northwind.example", password: `film only ${crypto.randomUUID()}` };
  await film.look(page.getByRole("main"), 0);
  await film.type(page.getByLabel("Your name"), "Maya Chen");
  await film.type(page.getByLabel("Work email"), person.email);
  await film.type(page.getByLabel("Password", { exact: true }), person.password.slice(0, 24));
  await film.click(page.getByRole("checkbox", { name: /Terms of Service/ }));
  await film.click(page.getByRole("button", { name: "Create account" }));
  await page.getByText("Check your email").waitFor();
  film.wide();
  await film.say("The email address must be confirmed before anything else is possible.");
  await film.hold(2_750);
  await film.endScene();
  await page.goto(await emailedLink(person.email, "/verify-email"));
  await expect(page.getByText("Your email address is verified")).toBeVisible();
  await page.getByLabel("Email").fill(person.email);
  await page.getByLabel("Password", { exact: true }).fill(person.password.slice(0, 24));
  await film.roll();
  await film.say("Confirmed. Signing in.");
  await film.click(page.getByRole("button", { name: "Sign in" }), 0);
  await expect(page).toHaveURL(/\/onboarding\/organization$/);
  await film.hold(900);

  // ------------------------------------------------------------------ organization, vault, customer
  await film.say("The organization keeps its data apart from everyone else's.", "2. Set up the business");
  await film.look(page.getByRole("main"), 0);
  await film.type(page.getByLabel("Organization name"), "Northwind Exchange");
  const slug = await page.getByLabel("Name in URLs").inputValue();
  const base = `/${slug}/testnet`;
  await film.click(page.getByRole("button", { name: "Create organization" }), 0);
  await expect(page).toHaveURL(new RegExp(`${base}/onboarding$`));
  film.wide();
  await expect(page.getByLabel("Vault address")).toBeVisible();
  await film.hold(1_400);
  await film.say("Its vault is a smart contract that only the business controls. Centrava holds no keys.");
  await film.look(page.getByLabel("Vault address"), 230);
  await film.type(page.getByLabel("Vault address"), vault);
  await film.hold(900);
  await film.click(page.getByRole("button", { name: "Add vault" }));
  await expect(page.getByText(/accepts XLM/)).toBeVisible();
  film.wide();
  await film.say(
    "One customer, one deposit address. It starts with W and carries the customer's number.",
    "3. Add a customer",
  );
  await film.type(page.getByLabel("Your ID for the customer"), "user_8842");
  await film.click(page.getByRole("button", { name: "Create customer and address" }));
  await expect(page.getByText("Waiting for the payment")).toBeVisible();
  await film.look(page.getByText(/^W[A-Z2-7]{68}$/).first(), 150);
  await film.hold(4_150);

  // ------------------------------------------------------------------ the first deposit
  film.wide();
  await film.say("A real transaction on the network. Nobody touches the dashboard now.", "4. Receive a deposit");
  await film.click(page.getByRole("button", { name: "Send test deposit" }));
  await film.hold(2_050);
  await film.endScene();
  await expect(page.getByText("Setup is complete")).toBeVisible();
  await film.roll();
  await film.say("Found, checked and credited, seconds after the ledger closed.");
  await film.hold(3_700);
  await film.endScene();
  await page.goto(`${base}/deposits`);
  await expect(page.getByRole("table", { name: "Deposits" }).locator("tbody tr")).toHaveCount(1);
  await film.roll();
  await film.click(page.getByRole("table", { name: "Deposits" }).locator("tbody a").first(), 0);
  await expect(page.getByRole("list", { name: "Deposit history" })).toBeVisible();
  await film.say("When it was confirmed, whose it is, and why Centrava believes that.", "5. See the evidence");
  await film.hold(1_850);
  await film.look(page.getByRole("list", { name: "Deposit history" }), 90);
  await film.hold(3_700);
  await film.say("Two sides that are always equal: the vault holds more, the customer is owed more.");
  await film.look(page.getByRole("table", { name: "Ledger postings" }), 60);
  await film.hold(4_600);
  await film.endScene();

  // Off camera: more customers who really pay, and a server that receives webhooks.
  const { data: destinations } = await session<{ data: { id: string }[] }>("get", "destinations");
  const destination = destinations[0]?.id ?? "";
  const { data: assets } = await session<{ data: { id: string; symbol: string; contract_id: string }[] }>(
    "get",
    "assets",
  );
  const xlm = assets.find((asset) => asset.symbol === "XLM");
  if (xlm === undefined) throw new Error("the asset list has no XLM");
  const pay = (to: string, amount: string) =>
    invoke(xlm.contract_id, "transfer", "--from", "e2e-admin", "--to", to, "--amount", amount);
  let answered = 0;
  const receiver = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      answered++;
      response.writeHead(204).end();
    });
  });
  await new Promise<void>((done) => receiver.listen(0, "127.0.0.1", done));
  const hook = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/webhooks/centrava`;

  // ------------------------------------------------------------------ for developers
  await page.goto(`${base}/developers/webhooks`);
  await film.roll();
  film.wide();
  await film.say(
    "The business's own server hears about every deposit, with a signed message.",
    "6. Connect your software",
  );
  await film.click(page.getByRole("button", { name: "Add endpoint" }).first());
  const dialog = page.getByRole("dialog");
  await film.type(dialog.getByLabel("URL"), hook);
  await film.pause(); // the next screen shows a secret
  await dialog.getByRole("button", { name: "Add endpoint" }).click();
  await dialog.getByLabel("I have stored it somewhere safe").check();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("heading", { name: "Webhook endpoint" })).toBeVisible();
  const endpointUrl = page.url();
  await page.goto(`${base}/developers/api-keys`);
  await page.getByRole("button", { name: "Create API key" }).first().click();
  await page.getByLabel("Name").fill("Backend");
  await page.getByLabel(/^Full access/).check();
  await page.getByRole("button", { name: "Create key" }).click();
  const apiKey = await page
    .getByRole("dialog")
    .getByText(/^ck_test_/)
    .innerText();
  /** Runs curl as a developer would; the terminal shows the same command with the key left out. */
  const curl = async (path: string, body: object) => {
    const { stdout } = await run("curl", [
      ...["-sS", "--fail-with-body", "-X", "POST", `${API_URL}/v1/${path}`],
      ...["-H", `Authorization: Bearer ${apiKey}`, "-H", "Content-Type: application/json"],
      ...["-H", `Idempotency-Key: ${crypto.randomUUID()}`],
      ...["-d", JSON.stringify(body)],
    ]);
    return JSON.parse(stdout) as Record<string, string>;
  };
  const addresses: string[] = [];
  await film.terminal("Your backend");
  await film.roll();
  await film.say("The same through the API or the TypeScript SDK: a customer, then an address.");
  for (const [index, [ref, name]] of CUSTOMERS.entries()) {
    const shown = index === 0;
    const customer = { external_ref: ref, display_name: name };
    if (shown) await film.print(`curl -X POST $API/v1/customers -d '${JSON.stringify(customer)}'`, "command");
    const created = await curl("customers", customer);
    if (shown) {
      await film.print(`{ "id": "${created["id"]}", "display_name": "${created["display_name"]}" }`, "good", 1_000);
      await film.print(`curl -X POST $API/v1/deposit-addresses -d '{"customer":"${created["id"]}", …}'`, "command");
    }
    const address = await curl("deposit-addresses", { customer: created["id"], destination });
    addresses.push(address["address"] ?? "");
    if (shown) {
      await film.print(`{ "routing_id": "${address["routing_id"]}",`, "good", 100);
      await film.print(`  "address": "${address["address"]}" }`, "good", 2_800);
      await film.pause();
    }
  }
  for (const [index, [, , amount]] of CUSTOMERS.entries()) await pay(addresses[index] ?? "", stroops(amount));
  await expect.poll(() => answered, { timeout: 90_000 }).toBeGreaterThanOrEqual(CUSTOMERS.length);
  await page.goto(endpointUrl);
  await expect(page.getByRole("table", { name: "Deliveries" }).locator("tbody tr").nth(5)).toBeVisible();
  await film.roll();
  await film.say("Six customers paid. Six signed messages delivered, each with a log and a retry button.");
  await film.hold(1_400);
  await film.look(page.getByRole("table", { name: "Deliveries" }), 50);
  await film.hold(3_900);
  film.wide();
  await film.click(nav("Customers"), 0);
  await expect(page.getByRole("link", { name: "user_1103" })).toBeVisible();
  await film.say(
    "Everything about one customer in one place, down to the QR code of their address.",
    "7. Know every customer",
  );
  await film.hold(2_050);
  await film.click(page.getByRole("link", { name: "user_1103" }), 0);
  await expect(page.getByRole("button", { name: "Show QR code" })).toBeVisible();
  await film.hold(1_400);
  await film.click(page.getByRole("button", { name: "Show QR code" }));
  await expect(page.getByRole("img", { name: "QR code of the deposit address" })).toBeVisible();
  await film.hold(3_700);
  await film.endScene();

  // ------------------------------------------------------------------ a payment nobody can be matched to
  const unknown = muxedContractStrategy.encode(
    { kind: "vault_contract", address: vault },
    4_242_424_242n,
  ).encodedAddress;
  await pay(unknown, "70000000");
  await expect
    .poll(async () => (await session<{ data: unknown[] }>("get", "deposits?status=unmatched")).data.length)
    .toBe(1);
  await page.goto(`${base}/deposits`);
  await expect(page.getByText("Unmatched", { exact: true }).last()).toBeVisible();
  await film.roll();
  await film.say(
    "Someone paid an address that belongs to no customer. Centrava does not guess.",
    "8. Nothing gets lost",
  );
  await film.hold(3_450);
  await film.click(
    nav("Exceptions")
      .or(page.getByRole("link", { name: /^Exceptions/ }))
      .first(),
    0,
  );
  const problem = page.getByRole("link", { name: /could not be attributed/ }).first();
  await expect(problem).toBeVisible();
  await film.say("The money waits in a suspense account, and a person is asked to look at it.");
  await film.hold(1_850);
  await film.click(problem, 0);
  await expect(page.getByRole("list", { name: "Exception history" })).toBeVisible();
  await film.hold(2_300);
  await film.click(page.getByRole("button", { name: "Start investigating" }));
  await film.say("Everything they do is recorded.");
  await film.look(page.getByRole("list", { name: "Exception history" }), 90);
  await film.hold(3_200);
  await film.endScene();

  // ------------------------------------------------------------------ a fake token
  const issuer = (await stellar("keys", "address", "e2e-admin")).trim();
  const lookalike = (
    await stellar(
      ...["contract", "asset", "deploy", "--asset", `USDC:${issuer}`],
      ...["--source-account", "e2e-admin", "--network", "local"],
    )
  ).trim();
  await film.terminal("An attacker");
  await film.roll();
  await film.say("Anyone can make a token and call it USDC. This one is worthless.", "9. Refuse fake money");
  await film.print('stellar contract asset deploy --asset "USDC:$ATTACKER"', "command");
  await film.print(lookalike, "dim", 700);
  await film.print("stellar contract invoke --id $FAKE_USDC -- transfer --to $CUSTOMER --amount 50000", "command");
  await film.pause();
  await invoke(
    lookalike,
    ...["transfer", "--from", "e2e-admin", "--to", addresses[0] ?? "", "--amount", "500000000000"],
  );
  await film.roll();
  await film.print("Transaction succeeded: 50,000 USDC", "bad", 1_800);
  await film.endScene();
  await expect
    .poll(async () => (await session<{ data: unknown[] }>("get", "exceptions?type=unsupported_asset")).data.length)
    .toBe(1);
  await page.goto(`${base}/exceptions`);
  const refused = page.getByRole("table", { name: "Exceptions" }).locator("tbody a").first();
  await expect(refused).toBeVisible();
  await film.roll();
  await film.say("No deposit and no credit. Centrava trusts the contract behind a token, never its name.");
  await film.hold(1_800);
  await film.click(refused, 0);
  await expect(page.getByRole("list", { name: "Exception history" })).toBeVisible();
  await film.hold(3_400);
  await film.endScene();

  // ------------------------------------------------------------------ the books match
  await film.terminal("The business's own key");
  await film.roll();
  await film.say("The business withdraws from its vault with its own key. Centrava cannot.", "10. Prove the books");
  await film.print("stellar contract invoke --id $VAULT -- withdraw --amount 1500000000", "command");
  await film.pause();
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
      "1500000000",
    ],
  );
  await film.roll();
  await film.print("Transaction succeeded: 150 XLM", "good", 1_600);
  await film.pause();
  await page.goto(`${base}/outflows`);
  await expect(page.getByRole("table", { name: "Outflows" })).toContainText("150 XLM");
  await film.roll();
  await film.say("It is recorded all the same, because the network is the source of truth.");
  await film.hold(3_450);
  await film.click(nav("Reconciliation"), 0);
  await film.say("Reconciliation compares the ledger with what the blockchain says the vault holds.");
  await film.hold(1_600);
  await film.click(page.getByRole("button", { name: "Run reconciliation" }));
  await film.click(page.getByRole("dialog").getByRole("button", { name: "Start" }));
  await film.hold(1_000);
  await film.endScene();
  await expect(page.getByText("Everything matches")).toBeVisible({ timeout: 60_000 });
  await film.roll();
  await film.say("Everything matches, down to the last unit.");
  await film.hold(1_600);
  await film.look(page.getByRole("table", { name: "Balances compared" }), 70);
  await film.hold(3_900);
  await film.endScene();

  // ------------------------------------------------------------------ a difference
  const old = await session<{ id: string }>("post", "destinations", {
    address: fromStack("E2E_FUNDED_VAULT"),
    label: "Old vault",
  });
  await session("put", `destinations/${old.id}/assets/${xlm.id}`);
  await page.goto(`${base}/reconciliation`);
  await film.roll();
  await film.say("Now an older vault that already held money before Centrava watched it.");
  await film.click(page.getByRole("button", { name: "Run reconciliation" }));
  await film.click(page.getByRole("dialog").getByRole("button", { name: "Start" }));
  await film.hold(800);
  await film.pause();
  await expect(page.getByText("1 of 2 balances does not match")).toBeVisible({ timeout: 60_000 });
  await film.roll();
  await film.say("The exact difference is found, and somebody is asked to explain it.");
  await film.hold(1_400);
  await film.look(page.getByText(/The network holds .*7\.0000000 XLM.* more than the ledger records/), 160);
  await film.hold(3_600);
  await film.endScene();

  // ------------------------------------------------------------------ a crash
  const books = async () => {
    const { rows } = await pool.query<{ deposits: string; owed: string }>(
      `select (select count(*) from deposits)::text as deposits,
              (select coalesce(-sum(p.amount), 0) from ledger_postings p join ledger_accounts a on a.id = p.account_id
                where a.type = 'customer_liability')::text as owed`,
    );
    const row = rows[0];
    if (row === undefined) throw new Error("no counts");
    return { text: `${row.deposits} deposits, ${formatAmount(row.owed, 7)} XLM owed to customers`, ...row };
  };
  film.card("chapter", "What if the server dies while payments arrive?", [], 3_600);
  await film.terminal("The server");
  await film.roll();
  await film.say(
    "Four customers pay. After the first payment, we kill the program that reads the network.",
    "11. Survive a crash",
  );
  const before = await books();
  await film.print(`Before:  ${before.text}`, "plain", 1_000);
  for (let n = 1; n <= 4; n++) {
    await film.pause();
    await pay(addresses[n] ?? "", "10000000");
    await film.roll();
    await film.print(`payment ${n} of 4 sent${n > 1 ? "  (nobody is reading)" : ""}`, n > 1 ? "dim" : "plain", 450);
    if (n === 1) {
      await film.print(`kill -9 ${indexer.pid}`, "command", 500);
      process.kill(indexer.pid, "SIGKILL");
      await film.print("The indexer is dead.", "bad", 900);
    }
  }
  await film.print("node apps/indexer/dist/main.js", "command");
  await film.pause();
  started.push(
    spawn(process.execPath, ["dist/main.js"], {
      cwd: join(repository, "apps/indexer"),
      env: { PATH: process.env["PATH"], ...indexer.env },
      stdio: "ignore",
    }),
  );
  await expect
    .poll(async () => (await fetch(`${INDEXER_URL}/readyz`).catch(() => undefined))?.status, { timeout: 60_000 })
    .toBe(200);
  await expect
    .poll(async () => Number((await books()).deposits), { timeout: 60_000 })
    .toBe(Number(before.deposits) + 4);
  const after = await books();
  expect(BigInt(after.owed)).toBe(BigInt(before.owed) + 40_000_000n);
  await film.roll();
  await film.print(`After:   ${after.text}`, "plain", 700);
  await film.print("Four more deposits, exactly 4 XLM more. None lost, none counted twice.", "good", 200);
  await film.say("It continues where it stopped. Nothing is lost and nothing is counted twice.");
  await film.hold(4_350);
  await film.endScene();

  // ------------------------------------------------------------------ the overview
  await page.goto(`${base}/overview?period=24h`);
  await expect(page.getByRole("table", { name: "Recent activity" })).toBeVisible();
  await expect(page.getByText("Indexer up to date")).toBeVisible();
  await film.roll();
  await film.say("What came in, what is owed, what needs attention.", "The whole picture");
  await film.hold(4_150);
  await film.scroll(page.getByRole("table", { name: "Recent activity" }), 420, 1_800);
  await film.hold(2_750);
  await film.endScene();
  film.card(
    "end",
    "Open source. Runs on your own server.",
    ["github.com/soumen0818/CENTRAVA", "Stellar testnet only. Not audited, not for real money."],
    6_500,
  );
  const reel = await film.save();
  process.stdout.write(`\nfilmed ${(reel.totalMs / 1000).toFixed(1)} s, ${reel.frames.length} frames\n`);

  // ------------------------------------------------------------------ pictures for the README
  const state = await page.context().storageState();
  const { data: deposits } = await session<{ data: { id: string }[] }>("get", "deposits?status=credited");
  const { data: customers } = await session<{ data: { id: string }[] }>("get", "customers?external_ref=user_1103");
  const { data: runs } = await session<{ data: { id: string }[] }>("get", "reconciliation-runs");
  const PAGES: [name: string, path: string][] = [
    ["landing", "/"],
    ["overview", `${base}/overview?period=24h`],
    ["deposits", `${base}/deposits`],
    ["deposit", `${base}/deposits/${deposits[0]?.id}`],
    ["customers", `${base}/customers`],
    ["customer", `${base}/customers/${customers[0]?.id}`],
    ["balances", `${base}/balances`],
    ["exceptions", `${base}/exceptions`],
    ["reconciliation", `${base}/reconciliation/${runs[0]?.id}`],
    ["webhook", new URL(endpointUrl).pathname],
    ["quick-start", `${base}/developers/quick-start`],
    ["audit-log", `/${slug}/testnet/settings/audit-log`],
    ["docs", "/docs"],
  ];
  const pictures = join(output, "pictures");
  await mkdir(pictures, { recursive: true });
  for (const [kind, colorScheme] of [
    ["desktop", "light"],
    ["desktop", "dark"],
    ["phone", "light"],
    ["phone", "dark"],
  ] as const) {
    const phone = devices["iPhone 15"];
    const context = await browser.newContext({
      storageState: state,
      colorScheme,
      ...(kind === "phone"
        ? {
            viewport: { width: 393, height: 852 },
            deviceScaleFactor: 2,
            isMobile: true,
            hasTouch: true,
            userAgent: phone?.userAgent,
          }
        : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }),
      baseURL: WEB_URL,
    });
    const camera = await context.newPage();
    for (const [name, path] of PAGES) {
      await camera.goto(path);
      await expect(camera.getByRole("heading", { level: 1 }).first()).toBeVisible();
      await camera.waitForTimeout(1_200); // data and charts
      await camera.screenshot({ path: join(pictures, `${kind}-${colorScheme}-${name}.png`) });
    }
    await context.clearCookies(); // last: the page for people without an account
    await camera.goto("/sign-up");
    await expect(camera.getByRole("button", { name: "Create account" })).toBeVisible();
    await camera.waitForTimeout(1_200);
    await camera.screenshot({ path: join(pictures, `${kind}-${colorScheme}-sign-up.png`) });
    await context.close();
  }
  await new Promise((done) => receiver.close(done));
  await closePool(pool);
});
