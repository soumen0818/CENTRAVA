import { CodeSnippet } from "@centrava/ui/react";
import type { Metadata } from "next";
import { Heading, MoreLink, PageIntro, Prose, Rows, Section, SiteButton } from "../../../components/site/parts";
import { docsUrl, REPOSITORY_URL } from "../../../lib/env";

export const metadata: Metadata = {
  title: "Developers",
  description:
    "Run Centrava on your computer, create deposit addresses with the REST API or the TypeScript SDK, and receive signed webhooks.",
};

// The same commands as the documentation's quick start, which a test runs (e2e/docs-quick-start.spec.ts).
const START = `git clone ${REPOSITORY_URL}.git centrava && cd centrava
pnpm install
pnpm env:init      # creates .env with random local passwords
pnpm dev:infra     # PostgreSQL and a private Stellar network
pnpm db:migrate
pnpm db:seed       # the list of assets, and a sample organization
pnpm dev`;

const DEPOSITS = `import { Centrava } from "@centrava/sdk";

const centrava = new Centrava({
  apiKey: process.env.CENTRAVA_API_KEY!, // ck_test_…
  baseUrl: "http://localhost:4000",
});

for await (const deposit of centrava.deposits.list({ status: "credited" })) {
  console.log(deposit.amount_formatted, deposit.asset.symbol);
}`;

const WEBHOOK = `import { verifyWebhook, WebhookVerificationError } from "@centrava/sdk/webhooks";

app.post("/webhooks/centrava", express.raw({ type: "application/json" }), async (req, res) => {
  let event;
  try {
    event = verifyWebhook({
      payload: req.body,
      headers: req.headers,
      secret: process.env.CENTRAVA_WEBHOOK_SECRET!,
    });
  } catch (error) {
    if (!(error instanceof WebhookVerificationError)) throw error;
    return res.sendStatus(400);
  }
  await saveOnce(event.id, event); // your code: the same event can arrive twice
  res.sendStatus(204);
});`;

const RULES = [
  {
    title: "Amounts are exact",
    text: "Amounts are text in the asset’s smallest unit, never decimals that a computer could round. A ready-to-show version comes with each one.",
  },
  {
    title: "Retries are safe",
    text: "Send an idempotency key with a request that creates something. If the connection drops, send it again and get the first answer back.",
  },
  {
    title: "Errors say what to do",
    text: "Each error has a stable code, a plain sentence and a request ID. The documentation lists every code.",
  },
  {
    title: "Keys do only what you allow",
    text: "Choose the permissions of each API key when you create it. The secret is shown once, and you can revoke the key at any time.",
  },
];

export default function DevelopersPage() {
  return (
    <>
      <PageIntro title="From nothing to a credited deposit on your own computer">
        <p>
          Everything runs locally, on a private Stellar network with play money. You need Node.js, pnpm, Docker, Rust, a
          C compiler and the Stellar CLI; the quick start names the versions.
        </p>
        <div className="mt-2 flex flex-wrap gap-3">
          <SiteButton href={docsUrl("/quick-start")}>Follow the quick start</SiteButton>
          <SiteButton href={REPOSITORY_URL} variant="secondary">
            View the source on GitHub
          </SiteButton>
        </div>
      </PageIntro>

      <Section raised className="flex flex-col gap-16 md:gap-20">
        {[
          {
            title: "Start Centrava",
            text: "Copy these commands into a terminal. They set up a database and a private Stellar network, then start every part of Centrava.",
            more: { href: docsUrl("/quick-start"), label: "All the steps" },
            sample: { id: "shell", label: "Shell", code: START },
          },
          {
            title: "Read deposits",
            text: "Lists load page by page as you go through them. Everything in the SDK is typed, and it has no other packages behind it. It is not on npm yet; install it from the source code.",
            more: { href: `${REPOSITORY_URL}/blob/main/packages/sdk/README.md`, label: "The SDK guide" },
            sample: { id: "ts", label: "TypeScript", code: DEPOSITS },
          },
          {
            title: "Receive a webhook",
            text: "Check the signature before you believe a message. Centrava follows the Standard Webhooks format, so libraries for other languages work too.",
            more: { href: docsUrl("/guides/verifying-signatures"), label: "Check signatures" },
            sample: { id: "ts", label: "TypeScript", code: WEBHOOK },
          },
        ].map(({ title, text, more, sample }) => (
          <div key={title} className="grid gap-x-16 gap-y-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <div className="flex flex-col gap-4">
              <h2 className="text-[1.5rem] leading-8 font-semibold tracking-[-0.03em]">{title}</h2>
              <Prose>
                <p>{text}</p>
              </Prose>
              <MoreLink href={more.href}>{more.label}</MoreLink>
            </div>
            <CodeSnippet className="min-w-0" title={title} samples={[sample]} />
          </div>
        ))}
      </Section>

      <Section>
        <Heading>Made for code that handles money</Heading>
        <div className="mt-10">
          <Rows rows={RULES} />
        </div>
      </Section>

      <Section raised>
        <Heading>Where to go next</Heading>
        <ul className="mt-10 grid border-t border-medium md:grid-cols-2 md:gap-x-16">
          {[
            {
              href: docsUrl("/concepts/deposit-lifecycle"),
              label: "Life of a deposit",
              text: "What each status means",
            },
            { href: docsUrl("/api"), label: "Using the API", text: "Keys, amounts, lists and safe retries" },
            { href: docsUrl("/errors"), label: "Errors", text: "Every code, and what to do about it" },
            {
              href: `${REPOSITORY_URL}/tree/main/examples/merchant-node`,
              label: "Example shop",
              text: "A small app that you can run and copy",
            },
            { href: docsUrl("/guides/deploying-a-vault"), label: "Deploy a vault", text: "The contract you own" },
            { href: docsUrl("/self-hosting"), label: "Run it yourself", text: "On your own server, with one script" },
          ].map(({ href, label, text }) => (
            <li key={label} className="flex flex-col gap-1 border-b border-subtle py-5">
              <MoreLink href={href}>{label}</MoreLink>
              <span className="text-[1rem] leading-6 text-secondary">{text}</span>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}
