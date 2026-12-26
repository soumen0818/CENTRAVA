// The demo of the MVP: every item of the Definition of Done (docs/product/prd-mvp.md §7), shown on the
// real system with a private Stellar network. Nothing is staged: each step also checks what it shows, so
// a broken promise stops the recording. Waits and secrets are cut out.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { closePool, createPool } from "@centrava/db/testing";
import { formatAmount } from "@centrava/sdk";
import { muxedContractStrategy, parseAddress } from "@centrava/stellar";
import type { Page } from "@playwright/test";
import { createOrganization, fromStack, newPerson, signIn, signUp } from "../support/people.js";
import { API_URL, INDEXER_URL, WEB_URL } from "../support/ports.js";
import { expect, test } from "../support/test.js";
import { Recorder, SCALE, VIEW } from "./recorder.js";

const run = promisify(execFile);
const repository = resolve(import.meta.dirname, "../../../..");
const output = join(repository, "demo-output");
const SHOP_PORT = 3290;
const SHOP_URL = `http://127.0.0.1:${SHOP_PORT}`;

const started: ChildProcess[] = [];
let folder: string;
test.beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "centrava-demo-"));
});
test.afterAll(async () => {
  for (const child of started) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    const exited = new Promise((done) => child.once("exit", done));
    child.kill("SIGTERM");
    await exited;
  }
  await rm(folder, { recursive: true, force: true });
});

const stellarEnv = () => ({ ...process.env, XDG_CONFIG_HOME: fromStack("E2E_STELLAR_HOME") });

async function invoke(contract: string, ...args: string[]): Promise<void> {
  await run(
    "stellar",
    ["contract", "invoke", "--id", contract, "--source-account", "e2e-admin", "--network", "local", "--", ...args],
    { timeout: 120_000, env: stellarEnv() },
  );
}

async function answers(url: string): Promise<void> {
  await expect.poll(async () => (await fetch(url).catch(() => undefined))?.status, { timeout: 60_000 }).toBe(200);
}

/** What the last lines of a long command say. */
const tail = (text: string, pattern: RegExp) => text.split("\n").filter((line) => pattern.test(line));

test("the MVP's Definition of Done", async ({ page, browser }) => {
  const strip = await (await browser.newContext({ viewport: VIEW, deviceScaleFactor: SCALE })).newPage();
  const film = await Recorder.create(page, strip, join(output, "frames"));
  const indexer = JSON.parse(fromStack("E2E_INDEXER")) as { pid: number; env: Record<string, string> };
  // The indexer's role: row-level security shows the database's owner nothing without a tenant.
  const pool = createPool({ url: indexer.env["DATABASE_URL_SYSTEM"] ?? "", applicationName: "demo", max: 1 });
  const vault = fromStack("E2E_OPERATIONS_VAULT");

  const session = async <T>(method: "get" | "post" | "put", path: string, data?: object): Promise<T> => {
    const response = await page.request[method](`/api/v1/${path}`, {
      headers: { Origin: WEB_URL, "Centrava-Environment": "testnet" },
      ...(data ? { data } : {}),
    });
    expect(response.ok(), `${method} ${path}: ${await response.text()}`).toBe(true);
    return (await response.json()) as T;
  };

  // ------------------------------------------------------------------ the beginning
  await film.chapter(
    null,
    "Centrava: the testnet MVP",
    "13 promises, shown one after the other on the running system.",
  );
  await film.card("Every deposit: found, matched, recorded and proven", [
    "This recording runs the real system against a private Stellar network with play money.",
    "The payments and the crash are real. Waiting times are cut.",
  ]);
  await film.resume();
  await film.hold(5_000);
  await film.pause();

  const person = newPerson();
  await page.goto("/sign-up");
  await signUp(page, person);
  await signIn(page, person);
  await expect(page).toHaveURL(/\/onboarding\/organization$/);

  // ------------------------------------------------------------------ 1: created through the UI and the API
  await film.chapter(1, "Set up in the dashboard and through the API", "A new business creates its organization.");
  await film.resume();
  await film.type(page.getByLabel("Organization name"), "Northwind Exchange");
  await film.point(page.getByRole("button", { name: "Create organization" }));
  const slug = await createOrganization(page, "Northwind Exchange");
  const base = `/${slug}/testnet`;
  await film.say("It adds its own vault, a contract that only the business controls. Centrava holds no keys.");
  await film.type(page.getByLabel("Vault address"), vault);
  await film.click(page.getByRole("button", { name: "Add vault" }));
  await expect(page.getByText(/accepts XLM/)).toBeVisible();
  await film.say("Then a customer. They get a deposit address of their own.");
  await film.type(page.getByLabel("Your ID for the customer"), "user_8842");
  await film.click(page.getByRole("button", { name: "Create customer and address" }));
  await expect(page.getByText("Waiting for the payment")).toBeVisible();
  await film.hold(1_500);
  await film.pause();

  const { data: destinations } = await session<{ data: { id: string }[] }>("get", "destinations");
  const mainDestination = destinations[0]?.id ?? "";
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
  const curl = async (path: string, body: object, ...extra: string[]) => {
    const { stdout } = await run("curl", [
      ...["-sS", "--fail-with-body", "-X", "POST", `${API_URL}/v1/${path}`],
      ...["-H", `Authorization: Bearer ${apiKey}`, "-H", "Content-Type: application/json"],
      ...extra.flatMap((header) => ["-H", header]),
      ...["-d", JSON.stringify(body)],
    ]);
    return JSON.parse(stdout) as Record<string, string>;
  };
  const showCurl = async (path: string, body: object, fields: readonly string[], ...extra: string[]) => {
    const headers = ['-H "Authorization: Bearer $KEY"', ...extra.map((header) => `-H "${header}"`)].join(" ");
    await film.print(`curl -X POST $API/v1/${path} ${headers} -d '${JSON.stringify(body)}'`, "command");
    const answer = await curl(path, body, ...extra);
    await film.print(`{ ${fields.map((field) => `"${field}": "${answer[field]}"`).join(", ")} }`);
    return answer;
  };
  await film.terminal("The same through the API");
  await film.resume();
  await film.say("The same with an API key: a destination, a customer and a deposit address.", 1_500);
  await showCurl("destinations", { address: fromStack("E2E_SHOP_VAULT"), label: "Second vault" }, ["id", "label"]);
  const second = await showCurl("customers", { external_ref: "user_9001" }, ["id", "external_ref"]);
  const address = await showCurl(
    "deposit-addresses",
    { customer: second["id"], destination: mainDestination },
    ["id", "routing_id", "address"],
    "Idempotency-Key: signup-9001",
  );
  await film.hold(3_000);

  // ------------------------------------------------------------------ 2: the address decodes back
  await film.chapter(2, "The address names the vault and the customer", "A W address is the vault plus a number.");
  await film.print("");
  await film.print(`parseAddress("${address["address"]}")`, "command");
  const parsed = parseAddress(address["address"] ?? "");
  await film.print(`vault       ${parsed.base}`);
  await film.print(`routing ID  ${parsed.id}`);
  expect(parsed).toEqual({ kind: "muxed_contract", base: vault, id: BigInt(address["routing_id"] ?? "") });
  await film.print("Both are exactly the vault and the routing ID from above.", "good");
  await film.say("Decoding it gives back both, exactly. That is how a payment finds its customer.");
  await film.pause();

  // ------------------------------------------------------------------ 3: a payment is credited
  await page.goto(`${base}/onboarding`);
  await expect(page.getByText("Waiting for the payment")).toBeVisible();
  await film.chapter(3, "A payment is found, checked and credited", "A real payment on the test network.");
  await film.resume();
  await film.click(page.getByRole("button", { name: "Send test deposit" }));
  await expect(page.getByText("Setup is complete")).toBeVisible({ timeout: 45_000 });
  await film.say("Credited to the right customer, seconds after the ledger closed. The page updates by itself.");
  await page.goto(`${base}/deposits?status=credited`);
  await film.click(page.getByRole("table", { name: "Deposits" }).locator("tbody a").first());
  await expect(page.getByRole("list", { name: "Deposit history" })).toBeVisible();
  await film.say("Each deposit shows its history, its owner and why Centrava believes it.");
  await film.point(page.getByRole("table", { name: "Ledger postings" }));
  await film.say("Two ledger entries that add up to zero: the vault holds more, and the customer is owed more.");
  await film.pause();

  // ------------------------------------------------------------------ 9: the sample app
  await page.goto(`${base}/developers/webhooks`);
  await page.getByRole("button", { name: "Add endpoint" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("URL").fill(`${SHOP_URL}/webhooks/centrava`);
  await dialog.getByRole("button", { name: "Add endpoint" }).click();
  const webhookSecret = await dialog.getByText(/^whsec_/).innerText();
  await dialog.getByLabel("I have stored it somewhere safe").check();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("heading", { name: "Webhook endpoint" })).toBeVisible();
  const endpointUrl = page.url();
  started.push(
    spawn(process.execPath, ["src/main.ts"], {
      cwd: join(repository, "examples/merchant-node"),
      env: {
        PATH: process.env["PATH"],
        CENTRAVA_API_URL: API_URL,
        CENTRAVA_API_KEY: apiKey,
        CENTRAVA_DESTINATION: mainDestination,
        CENTRAVA_WEBHOOK_SECRET: webhookSecret,
        PORT: String(SHOP_PORT),
        DATABASE_FILE: join(folder, "shop.db"),
      },
      stdio: "ignore",
    }),
  );
  await answers(SHOP_URL);
  const { data: assets } = await session<{ data: { id: string; symbol: string; contract_id: string }[] }>(
    "get",
    "assets",
  );
  const xlm = assets.find((asset) => asset.symbol === "XLM");
  if (xlm === undefined) throw new Error("the asset list has no XLM");
  const pay = (to: string, amount: string) =>
    invoke(xlm.contract_id, "transfer", "--from", "e2e-admin", "--to", to, "--amount", amount);

  await page.goto(SHOP_URL);
  await film.chapter(
    9,
    "An example shop hears about it",
    "A separate small app that uses only the public API and SDK.",
  );
  await film.resume();
  await film.type(page.getByLabel("Name"), "Asha");
  await film.click(page.getByRole("button", { name: "Add user" }));
  await film.click(page.getByRole("button", { name: "Get a deposit address" }));
  const shopAddress = await page.getByText(/^W[A-Z2-7]{68}$/).innerText();
  await film.say("Asha pays 2.5 XLM to this address.", 1_500);
  await pay(shopAddress, "25000000");
  await expect(page.getByText("2.5 XLM", { exact: true })).toBeVisible();
  await expect(page.getByText(/^2\.5 XLM at /)).toBeVisible();
  await film.say("The shop got a signed webhook, checked the signature and shows the payment.");
  await page.goto(endpointUrl);
  await film.say("Now the same message is sent a second time, as after a network problem.", 1_800);
  await film.click(page.getByRole("table", { name: "Deliveries" }).locator("tbody a").first());
  await film.click(page.getByRole("button", { name: "Send again" }));
  await expect(page.getByRole("list", { name: "Attempts" }).getByRole("listitem")).toHaveCount(2);
  await film.hold(1_200);
  await page.goto(SHOP_URL);
  await expect(page.getByText("2 times, handled once")).toBeVisible();
  await film.point(page.getByText("2 times, handled once"));
  await film.say("Both carry the same event ID, so the shop knows it is a repeat and counts the money once.");
  await film.pause();

  // ------------------------------------------------------------------ 6: an unknown customer number
  const unknown = muxedContractStrategy.encode(
    { kind: "vault_contract", address: vault },
    4_242_424_242n,
  ).encodedAddress;
  await film.terminal("Someone pays an address that belongs to nobody");
  await film.chapter(6, "A payment nobody can be matched to", "The vault is right, but no customer has this number.");
  await film.resume();
  await film.print(`stellar contract invoke … -- transfer --to ${unknown} --amount 70000000`, "command");
  await pay(unknown, "70000000");
  await film.print("Transaction succeeded: 7 XLM", "good");
  await film.hold(1_000);
  await film.pause();
  await expect
    .poll(async () => (await session<{ data: unknown[] }>("get", "deposits?status=unmatched")).data.length, {
      timeout: 45_000,
    })
    .toBe(1);
  await page.goto(`${base}/deposits?status=unmatched`);
  const unmatched = page.getByRole("table", { name: "Deposits" }).locator("tbody a").first();
  await expect(unmatched).toBeVisible();
  await film.resume();
  await film.say("It is not lost and nobody is credited by guesswork: it is listed as unmatched.");
  await film.click(unmatched);
  await expect(page.getByText("Held in suspense")).toBeVisible();
  await film.say("The money waits in a suspense account, with the reason.");
  await film.click(page.getByRole("link", { name: /could not be attributed/ }));
  await expect(page.getByRole("list", { name: "Exception history" })).toBeVisible();
  await film.say("An exception asks a person to look at it, and records everything they do.");
  await film.pause();

  // ------------------------------------------------------------------ 7: money out, and the books match
  await film.terminal("The business withdraws from its vault with its own key");
  await film.chapter(7, "Money going out is recorded, and the books match", "The business withdraws 1.5 XLM itself.");
  await film.resume();
  await film.print("stellar contract invoke --id $VAULT … -- withdraw --amount 15000000", "command");
  await invoke(
    vault,
    ...["withdraw", "--operator", "e2e-admin", "--token", xlm.contract_id, "--to", "e2e-admin", "--amount", "15000000"],
  );
  await film.print("Transaction succeeded: 1.5 XLM", "good");
  await film.hold(800);
  await film.pause();
  await page.goto(`${base}/outflows`);
  await expect(page.getByRole("table", { name: "Outflows" })).toContainText("1.5 XLM", { timeout: 45_000 });
  await film.resume();
  await film.say("Centrava saw it, although it did not send it.");
  const reconcile = async (result: string) => {
    await film.click(page.getByRole("button", { name: "Run reconciliation" }));
    await film.click(page.getByRole("dialog").getByRole("button", { name: "Start" }));
    await expect(page.getByText(result)).toBeVisible({ timeout: 60_000 });
  };
  await page.goto(`${base}/reconciliation`);
  await film.say("Reconciliation compares the ledger with what the network says the vault holds.", 2_000);
  await reconcile("Everything matches");
  await film.point(page.getByRole("table", { name: "Balances compared" }));
  await film.say("Everything matches, to the last unit.");
  await film.pause();

  // ------------------------------------------------------------------ 8: a mismatch is found
  const old = await session<{ id: string }>("post", "destinations", {
    address: fromStack("E2E_FUNDED_VAULT"),
    label: "Old vault",
  });
  await session("put", `destinations/${old.id}/assets/${xlm.id}`);
  await page.goto(`${base}/reconciliation`);
  await film.chapter(8, "A difference does not stay hidden", "This older vault got 7 XLM before Centrava watched it.");
  await film.resume();
  await film.hold(2_500);
  await reconcile("1 of 2 balances does not match");
  await film.point(page.getByText(/The network holds .*7\.0000000 XLM.* more than the ledger records/));
  await film.say("Reconciliation names the vault and the exact difference, and opens an exception.");
  await film.pause();

  // ------------------------------------------------------------------ 5: the indexer is killed
  const books = async () => {
    const { rows } = await pool.query<Record<"deposits" | "entries" | "events" | "owed", string>>(
      `select (select count(*) from deposits)::text as deposits, (select count(*) from journal_entries)::text as entries,
              (select count(*) from outbox_events where type like 'deposit.%')::text as events,
              (select coalesce(-sum(p.amount), 0) from ledger_postings p join ledger_accounts a on a.id = p.account_id
                where a.type = 'customer_liability')::text as owed`,
    );
    const row = rows[0];
    if (row === undefined) throw new Error("no counts");
    return row;
  };
  const xlmText = (stroops: string) => `${formatAmount(stroops, 7)} XLM`;
  const line = (label: string, row: Awaited<ReturnType<typeof books>>) =>
    `${label.padEnd(13)} deposits ${row.deposits}   ledger entries ${row.entries.padStart(2)}   webhook events ${row.events}   owed to customers ${xlmText(row.owed)}`;
  await film.terminal("The program that reads the network is killed while payments arrive");
  await film.chapter(
    5,
    "A crash loses nothing and repeats nothing",
    "Six payments of 1 XLM. After two, the indexer is killed.",
  );
  await film.resume();
  const before = await books();
  await film.print(line("Before", before));
  const amount = "10000000";
  for (let n = 1; n <= 6; n++) {
    await pay(address["address"] ?? "", amount);
    await film.print(`payment ${n} of 6 sent${n > 2 ? "   (nobody is reading)" : ""}`, n > 2 ? "bad" : "plain");
    if (n === 2) {
      await film.print(`kill -9 ${indexer.pid}`, "command");
      process.kill(indexer.pid, "SIGKILL");
      await film.print("The indexer is dead.", "bad");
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
  await answers(`${INDEXER_URL}/readyz`);
  await expect
    .poll(async () => Number((await books()).deposits), { timeout: 60_000 })
    .toBe(Number(before.deposits) + 6);
  const after = await books();
  await film.resume();
  await film.print(line("After", after));
  expect(after).toEqual({
    deposits: String(Number(before.deposits) + 6),
    entries: String(Number(before.entries) + 6),
    events: String(Number(before.events) + 6),
    owed: String(BigInt(before.owed) + 60_000_000n),
  });
  await film.print("Exactly 6 more of each, and exactly 6 XLM more owed.", "good");
  await film.say("It started again where it had stopped. All six payments are there, each one once.");

  // ------------------------------------------------------------------ 4: a replay changes nothing
  await film.chapter(
    4,
    "Reading the same ledgers again changes nothing",
    "Operators can replay old ledgers, for example after a fix.",
  );
  const { rows: ledgers } = await pool.query<{ first: number; last: number }>(
    "select min(ledger)::int as first, max(ledger)::int as last from chain_events",
  );
  const range = ledgers[0] ?? { first: 0, last: 0 };
  await film.print(
    `pnpm db:replay --network local --from ${range.first} --to ${range.last} --reason "demo" …`,
    "command",
  );
  await run(
    process.execPath,
    [
      ...["packages/db/dist/cli/replay.js", "--network", "local", "--from", `${range.first}`, "--to", `${range.last}`],
      ...["--requested-by", crypto.randomUUID(), "--actor", "demo@example.test", "--reason", "demo"],
    ],
    { cwd: repository, env: { PATH: process.env["PATH"], DATABASE_URL_SYSTEM: indexer.env["DATABASE_URL_SYSTEM"] } },
  );
  await expect
    .poll(async () => (await pool.query("select 1 from replay_requests where status = 'completed'")).rowCount, {
      timeout: 60_000,
    })
    .toBe(1);
  const replayed = await books();
  await film.print(line("After replay", replayed));
  expect(replayed).toEqual(after);
  await film.print("Nothing changed.", "good");
  await film.say("No second deposit, no second ledger entry, no second webhook.");
  await film.pause();

  // ------------------------------------------------------------------ 10, 11: the checks of every change
  const color = { NO_COLOR: "1", FORCE_COLOR: "0" };
  await film.terminal("The checks that run for every change");
  await film.chapter(
    10,
    "One business never sees another",
    "Every API route is tried with a foreign key and foreign IDs.",
  );
  await film.resume();
  await film.print("pnpm --filter @centrava/api test:integration cross-tenant api-keys", "command");
  await film.pause();
  const tests = await run("pnpm", ["--filter", "@centrava/api", "test:integration", "cross-tenant", "api-keys"], {
    cwd: repository,
    env: { ...process.env, ...color },
    timeout: 300_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  const summary = tail(tests.stdout, /^\s*(Test Files|Tests)\s/);
  expect(summary).toHaveLength(2);
  await film.resume();
  for (const text of summary) await film.print(text, "good");
  await film.say("The same tests run on GitHub before every release, together with the limits of each API key.");
  await film.chapter(11, "No secrets in the public code", "The whole history is searched for keys and passwords.");
  await film.print("");
  await film.print("gitleaks git . --redact", "command");
  const leaks = await run("gitleaks", ["git", ".", "--redact", "--no-banner", "--no-color"], { cwd: repository });
  const verdict = tail(leaks.stderr, /commits scanned|no leaks found/).map((text) => text.replace(/^\S+\s+INF\s+/, ""));
  expect(verdict.at(-1)).toContain("no leaks found");
  for (const text of verdict) await film.print(text, "good");
  await film.print("git ls-files | grep '\\.env'", "command");
  const { stdout: tracked } = await run("git", ["ls-files"], { cwd: repository });
  const envFiles = tail(tracked, /(^|\/)\.env/);
  for (const text of envFiles) await film.print(text);
  expect(envFiles.every((text) => text.endsWith(".env.example"))).toBe(true);
  await film.say("Only the example files with placeholders are public.");
  await film.pause();

  // ------------------------------------------------------------------ 12: the testnet is unmistakable
  await page.goto(`${base}/overview`);
  await expect(page.getByRole("table", { name: "Recent activity" })).toBeVisible();
  await film.chapter(12, "Nobody can mistake this for real money", "Every page of the dashboard carries this banner.");
  await film.resume();
  await film.point(page.getByTestId("environment-banner"));
  await film.hold(2_500);
  await page.goto(`/${slug}/mainnet/overview`);
  await expect(page.getByText("Mainnet is not enabled")).toBeVisible();
  await film.say("The real network is switched off, until its own safety checks are passed.");
  await film.pause();

  // ------------------------------------------------------------------ 13: a newcomer can do it
  await page.goto("/docs/quick-start");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await film.chapter(
    13,
    "A new developer gets there alone",
    "The quick start leads from nothing to a credited deposit.",
  );
  await film.resume();
  await scroll(page, film);
  await film.say(
    "On an empty computer it took under 9 minutes, plus reading. Its commands are tested with every change.",
  );
  await film.pause();

  // ------------------------------------------------------------------ the end
  await film.chapter(null, "Centrava: the testnet MVP", "Testnet only. Not audited, and not for real money.");
  await film.card("13 of 13", [
    "The evidence for each promise: docs/product/mvp-acceptance.md",
    "Source: github.com/soumen0818/CENTRAVA",
  ]);
  await film.resume();
  await film.hold(5_000);

  await mkdir(output, { recursive: true });
  const seconds = await film.save(join(output, "centrava-mvp-demo.mp4"));
  await closePool(pool);
  const clock = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
  const contents = film.chapters.map(({ atMs, item, title }) => `${clock(atMs)}  ${item ?? "–"}  ${title}`).join("\n");
  await writeFile(join(output, "contents.txt"), `${contents}\n`);
  process.stdout.write(`\n${contents}\nlength ${clock(seconds * 1000)}\n`);
});

/** Scrolls slowly enough to follow. */
async function scroll(page: Page, film: Recorder): Promise<void> {
  await film.hold(1_500);
  for (let step = 0; step < 40; step++) {
    await page.mouse.wheel(0, 45);
    await film.hold(50);
  }
}
