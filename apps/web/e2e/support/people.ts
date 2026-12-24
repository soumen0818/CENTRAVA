// What a person does with the sign-up and sign-in pages, and with their inbox.
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";

export interface Person {
  readonly email: string;
  readonly password: string;
}

export function newPerson(): Person {
  return { email: `person-${randomUUID()}@example.test`, password: `test only ${randomUUID()}` };
}

/** Set by support/stack.ts. */
export function fromStack(name: "E2E_VAULT" | "E2E_OPERATIONS_VAULT" | "E2E_API_LOG" | "E2E_STELLAR_HOME"): string {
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

/** Presses a button; when the API says "too many attempts" (3 per 10 s per address), waits and retries. */
async function submit(page: Page, button: string, done: () => Promise<void>): Promise<void> {
  const limited = page.getByText("Too many attempts");
  for (let attempt = 0; attempt < 4; attempt++) {
    await page.getByRole("button", { name: button }).click();
    const outcome = await Promise.race([
      done().then(() => "done" as const),
      limited.waitFor().then(() => "limited" as const),
    ]);
    if (outcome === "done") return;
    await page.waitForTimeout(11_000);
  }
  throw new Error(`"${button}" was rate limited every time`);
}

/** Fills the sign-up form (already open), then opens the emailed link, which ends at sign-in. */
export async function signUp(page: Page, person: Person): Promise<void> {
  await page.getByLabel("Your name").fill("Test Person");
  await page.getByLabel("Work email").fill(person.email);
  await page.getByLabel("Password", { exact: true }).fill(person.password);
  await submit(page, "Create account", () => page.getByText("Check your email").waitFor());
  await page.goto(await emailedLink(person.email, "/verify-email"));
  await expect(page.getByText("Your email address is verified")).toBeVisible();
}

export async function signIn(page: Page, person: Person): Promise<void> {
  await page.getByLabel("Email").fill(person.email);
  await page.getByLabel("Password", { exact: true }).fill(person.password);
  await submit(page, "Sign in", () => page.waitForURL((url) => url.pathname !== "/sign-in"));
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
