// The landing page. Every statement here must be true today: the product's limits are part of the text.
import { CodeSnippet } from "@centrava/ui/react";
import type { Metadata } from "next";
import Link from "next/link";
import { DepositStory } from "../../components/site/deposit-story";
import { MatchingBoard } from "../../components/site/matching-board";
import {
  Container,
  Heading,
  MoreLink,
  Prose,
  Rows,
  Section,
  SiteButton,
  SubHeading,
  TextLink,
} from "../../components/site/parts";
import { ProductShot } from "../../components/site/product-shot";
import { docsUrl, REPOSITORY_URL } from "../../lib/env";

export const metadata: Metadata = {
  description:
    "Centrava gives each of your customers a Stellar deposit address, records every payment in a double-entry ledger, and proves that the ledger matches the blockchain. Open source, testnet only.",
};

const QUESTIONS = [
  {
    title: "Whose money is this?",
    text: "Each customer pays their own address, so the payment itself says who it belongs to.",
  },
  {
    title: "Did we already count it?",
    text: "One payment creates one deposit. A restart, or reading the same part of the network twice, never counts it again.",
  },
  {
    title: "What do we owe each customer?",
    text: "Every balance is the sum of ledger entries that you can read line by line.",
  },
  {
    title: "Do we really hold that much?",
    text: "Reconciliation compares the ledger with the blockchain, down to the smallest unit.",
  },
];

const SDK_SAMPLE = `const customer = await centrava.customers.create({
  external_ref: "user_8842",
});

const address = await centrava.depositAddresses.create({
  customer: customer.id,
  destination: "dst_…", // your vault
});

console.log(address.address); // W…: show this to your customer`;

const CURL_SAMPLE = `curl "$CENTRAVA_API_URL/v1/customers" \\
  -H "Authorization: Bearer $CENTRAVA_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"external_ref":"user_8842"}'

curl "$CENTRAVA_API_URL/v1/deposit-addresses" \\
  -H "Authorization: Bearer $CENTRAVA_API_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: address-user_8842" \\
  -d '{"customer":"cus_…","destination":"dst_…"}'`;

const ANSWERS = [
  {
    title: "Can I use it with real money?",
    text: "No. Centrava is in early development and works on Stellar’s test network only. Mainnet is switched off, and neither the software nor the vault contract has had an independent security audit.",
  },
  {
    title: "Does Centrava hold our funds?",
    text: "No. Customers pay into a vault that you deploy and control. Centrava has no key that can move money, and never asks for one.",
  },
  {
    title: "Which assets does it support?",
    text: "XLM, and assets issued on Stellar such as USDC. You choose which ones each vault accepts.",
  },
  {
    title: "Can every wallet and exchange pay a deposit address?",
    text: "Not yet. These addresses came with Stellar’s Protocol 30, and some wallets and exchanges cannot send to them. Test the ones your customers use. Support for M addresses and memos is planned.",
  },
  {
    title: "What does it cost?",
    text: "The software is free and open source. You run it on your own servers; there is no hosted service yet.",
  },
];

export default function LandingPage() {
  return (
    <>
      {/* The petrol band runs on behind the upper half of the picture, which stands on the page below it. */}
      <div className="bg-brand-panel text-brand-panel">
        <Container className="grid items-center gap-x-16 gap-y-12 pt-14 pb-56 md:pt-20 lg:grid-cols-[minmax(0,1.12fr)_minmax(0,1fr)] lg:pb-80">
          <div>
            <h1 className="text-[2.625rem] leading-[1.04] font-semibold tracking-[-0.045em] sm:text-[3.5rem] xl:text-[4.125rem]">
              <span className="block text-balance">Know whose deposit it is.</span>
              <span className="mt-2 block text-balance text-brand-panel-muted">Prove that every balance is right.</span>
            </h1>
            <p className="mt-7 max-w-[50ch] text-[1.125rem] leading-[1.875rem] text-pretty text-brand-panel-muted">
              For businesses that take deposits on Stellar. Centrava gives each customer their own address, records
              every payment in a double-entry ledger, and checks that ledger against the blockchain.
            </p>
            <div className="mt-9 flex flex-wrap gap-3">
              <SiteButton href="/sign-up" variant="on-brand">
                Create account
              </SiteButton>
              <SiteButton href={docsUrl()} variant="on-brand-secondary">
                Read the documentation
              </SiteButton>
            </div>
          </div>
          <MatchingBoard className="max-w-xl lg:max-w-none" />
        </Container>
      </div>
      <Container className="-mt-40 lg:-mt-60">
        <ProductShot
          first
          name="overview"
          width={2560}
          height={1500}
          alt="The Centrava overview page: the amount credited to customers this week as a chart, a reconciliation with a difference of zero, open exceptions and the latest deposits."
          caption="The overview page, with example data."
        />
      </Container>

      <Section className="grid gap-x-16 gap-y-10 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Heading className="self-start lg:sticky lg:top-28">Receiving money is easy. Accounting for it is not.</Heading>
        <Rows rows={QUESTIONS} stacked />
      </Section>

      <Section raised>
        <Heading>Follow one deposit from address to proof</Heading>
        <DepositStory />
      </Section>

      <Section>
        <div className="grid items-start gap-x-16 gap-y-6 md:grid-cols-2">
          <Heading>When a payment does not fit, nothing gets lost</Heading>
          <Prose>
            <p>
              Sometimes the customer is unknown, or the asset is one you do not accept. Money without a known owner is
              still recorded, apart from your customers’ balances, and an exception opens for your team.
            </p>
            <p>
              Each exception shows what happened, the evidence from the network, and everything your team did about it.
            </p>
            <MoreLink href="/product#exceptions">See how exceptions work</MoreLink>
          </Prose>
        </div>
        <div className="mt-12">
          <ProductShot
            name="exceptions"
            width={2560}
            height={1160}
            alt="The Centrava exceptions page: a list of unmatched deposits and one token that is not accepted, each with its severity and status."
            caption="The exceptions page, with example data."
          />
        </div>
      </Section>

      <Section raised>
        <div className="grid gap-x-16 gap-y-10 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <div className="flex flex-col gap-6">
            <Heading>A small API that is careful with money</Heading>
            <Prose>
              <p>
                Create a customer, ask for an address, show it to them. Amounts are exact, a repeated request never
                creates a second record, and every error says what to do next.
              </p>
              <p>The TypeScript SDK works today from the source code. It is not on npm yet.</p>
              <MoreLink href="/developers">For developers</MoreLink>
            </Prose>
          </div>
          <CodeSnippet
            className="min-w-0"
            title="Create a customer and a deposit address"
            samples={[
              { id: "sdk", label: "TypeScript", code: SDK_SAMPLE },
              { id: "curl", label: "cURL", code: CURL_SAMPLE },
            ]}
          />
        </div>
      </Section>

      <section className="bg-brand-panel text-brand-panel">
        <Container className="py-16 md:py-24">
          <Heading>Your keys stay yours</Heading>
          <p className="mt-6 max-w-[60ch] text-[1.0625rem] leading-7 text-brand-panel-muted">
            The vault is a contract on Stellar that you deploy with your own keys. Centrava knows its address and
            nothing more, so even someone who broke into Centrava could not move your funds.
          </p>
          <div className="mt-12 grid gap-x-16 gap-y-10 md:grid-cols-2">
            {[
              {
                title: "What Centrava does",
                items: [
                  "Reads the payments to your vault",
                  "Keeps the ledger and its evidence",
                  "Tells your systems and your team",
                ],
              },
              {
                title: "What Centrava cannot do",
                items: ["Move or freeze your funds", "Start a payment", "Change your vault or its rules"],
              },
            ].map(({ title, items }) => (
              <div key={title}>
                <SubHeading>{title}</SubHeading>
                <ul className="mt-4 border-t border-[rgb(255_255_255/0.18)]">
                  {items.map((item) => (
                    <li
                      key={item}
                      className="border-b border-[rgb(255_255_255/0.18)] py-3.5 text-[1.0625rem] leading-7 text-brand-panel-muted"
                    >
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          <Link
            href="/security"
            className="mt-10 inline-block text-[0.9375rem] font-medium underline underline-offset-4 hover:no-underline"
          >
            How Centrava protects your records
          </Link>
        </Container>
      </section>

      <Section className="grid gap-x-16 gap-y-10 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Heading className="self-start lg:sticky lg:top-28">Questions, answered plainly</Heading>
        <Rows rows={ANSWERS} stacked />
      </Section>

      <Section raised>
        <Heading>Try it with test money</Heading>
        <Prose className="mt-6">
          <p>
            The quick start runs all of Centrava on your own computer and takes you to a first credited deposit. The
            code is <TextLink href={REPOSITORY_URL}>open source on GitHub</TextLink>.
          </p>
        </Prose>
        <div className="mt-8 flex flex-wrap gap-3">
          <SiteButton href={docsUrl("/quick-start")}>Follow the quick start</SiteButton>
          <SiteButton href="/product" variant="secondary">
            See the product
          </SiteButton>
        </div>
      </Section>
    </>
  );
}
