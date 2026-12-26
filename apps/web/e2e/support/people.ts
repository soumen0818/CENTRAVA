// What a person does with the sign-up and sign-in pages, and with their inbox.
import { createHmac, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { closePool, createPool } from "@centrava/db/testing";
import { expect, type Page } from "@playwright/test";

export interface Person {
  readonly email: string;
  readonly password: string;
}

export function newPerson(): Person {
  return { email: `person-${randomUUID()}@example.test`, password: `test only ${randomUUID()}` };
}

/** Set by support/stack.ts. */
export function fromStack(
  name:
    | "E2E_VAULT"
    | "E2E_OPERATIONS_VAULT"
    | "E2E_FUNDED_VAULT"
    | "E2E_DEVELOPERS_VAULT"
    | "E2E_SHOP_VAULT"
    | "E2E_DATABASE_URL"
    | "E2E_API_LOG"
    | "E2E_STELLAR_HOME"
    | "E2E_INDEXER",
): string {
  const value = process.env[name];
  if (value === undefined) throw new Error(`${name} is not set: run through playwright.config.ts`);
  return value;
}

/** The link in the newest email to `address` whose URL contains `kind` (the API logs its emails). */
export async function emailedLink(address: string, kind: string): Promise<string> {
  let link: string | undefined;
  await expect
    .poll(async () => {
      const emails = (await readFile(fromStack("E2E_API_LOG"), "utf8")).split("email not sent").slice(1);
      link = emails
        .filter((email) => email.includes(`to=${address} `))
        .flatMap((email) => email.match(/https?:\/\/[^\s"\\]+/g) ?? [])
        .findLast((url) => url.includes(kind));
      return link;
    })
    .toBeTruthy();
  return link as string;
}

/** Presses a button; when the API says "too many attempts", waits and retries. */
function submit(page: Page, button: string, done: () => Promise<void>): Promise<void> {
  return withinLimit(page, () => page.getByRole("button", { name: button }).click(), done);
}

/** Fills the sign-up form (already open), then opens the emailed link, which ends at sign-in. */
export async function signUp(page: Page, person: Person): Promise<void> {
  await page.getByLabel("Your name").fill("Test Person");
  await page.getByLabel("Work email").fill(person.email);
  await page.getByLabel("Password", { exact: true }).fill(person.password);
  await page.getByRole("checkbox", { name: /Terms of Service/ }).check();
  await submit(page, "Create account", () => page.getByText("Check your email").waitFor());
  await page.goto(await emailedLink(person.email, "/verify-email"));
  await expect(page.getByText("Your email address is verified")).toBeVisible();
}

export async function signIn(page: Page, person: Person): Promise<void> {
  await page.getByLabel("Email").fill(person.email);
  await page.getByLabel("Password", { exact: true }).fill(person.password);
  await submit(page, "Sign in", () => page.waitForURL((url) => url.pathname !== "/sign-in"));
}

/**
 * Runs `action` (which sends a code to the API) until `done`: the API takes 3 of those requests per
 * 10 seconds from one address, and all tests share an address.
 */
export async function withinLimit(page: Page, action: () => Promise<void>, done: () => Promise<void>): Promise<void> {
  const limited = page.getByText("Too many attempts");
  for (let attempt = 0; attempt < 4; attempt++) {
    await action();
    const outcome = await Promise.race([
      done().then(() => "done" as const),
      limited.waitFor().then(() => "limited" as const),
    ]);
    if (outcome === "done") return;
    await page.waitForTimeout(11_000);
  }
  throw new Error("rate limited every time");
}

/** The code an authenticator app shows now (RFC 6238: SHA-1, 6 digits, 30 s). */
export function authenticatorCode(setupKey: string, now = Date.now()): string {
  const bits = [...setupKey.replace(/=+$/, "").toUpperCase()]
    .map((char) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(char).toString(2).padStart(5, "0"))
    .join("");
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)));
  const digest = createHmac("sha1", key).update(counter).digest();
  const offset = digest.readUInt8(digest.length - 1) & 0x0f;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/**
 * Makes the person's sign-ins look an hour old. The throwaway database only: there is no API for it,
 * and a trigger keeps `created_at` on every update, so the rows are replaced instead.
 */
export async function ageSignIns(person: Person): Promise<void> {
  const pool = createPool({ url: fromStack("E2E_DATABASE_URL"), applicationName: "web-e2e", max: 1 });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `CREATE TEMP TABLE aged ON COMMIT DROP AS
       SELECT * FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = $1)`,
      [person.email],
    );
    await client.query("UPDATE aged SET created_at = created_at - interval '1 hour'");
    await client.query("DELETE FROM sessions WHERE id IN (SELECT id FROM aged)");
    const { rowCount } = await client.query("INSERT INTO sessions SELECT * FROM aged");
    expect(rowCount).toBeGreaterThan(0);
    await client.query("COMMIT");
  } finally {
    client.release();
    await closePool(pool);
  }
}

/** From `/` with no organization: creates one and lands on its setup guide. */
export async function createOrganization(page: Page, name: string): Promise<string> {
  await expect(page).toHaveURL(/\/onboarding\/organization$/);
  await page.getByLabel("Organization name").fill(name);
  const slug = await page.getByLabel("Name in URLs").inputValue();
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page).toHaveURL(new RegExp(`/${slug}/testnet/onboarding$`));
  return slug;
}
