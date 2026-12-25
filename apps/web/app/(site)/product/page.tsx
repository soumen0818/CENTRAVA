import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Container, Heading, MoreLink, PageIntro, Prose, Section, SiteButton } from "../../../components/site/parts";
import { ProductShot } from "../../../components/site/product-shot";
import { docsUrl, REPOSITORY_URL } from "../../../lib/env";

export const metadata: Metadata = {
  title: "Product",
  description:
    "Deposit addresses, a double-entry ledger, reconciliation, exceptions and signed webhooks for businesses that take deposits on Stellar.",
};

function Feature({
  id,
  title,
  points,
  more,
  children,
}: {
  id: string;
  title: string;
  points: readonly string[];
  more: { href: string; label: string };
  children: ReactNode;
}) {
  return (
    <section id={id} className="scroll-mt-16 border-t border-medium py-12 md:py-16">
      <div className="grid gap-x-16 gap-y-6 md:grid-cols-2">
        <h2 className="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em]">{title}</h2>
        <div className="flex flex-col gap-6">
          <Prose>{children}</Prose>
          <ul className="border-t border-subtle">
            {points.map((point) => (
              <li key={point} className="border-b border-subtle py-3 text-[1rem] leading-6">
                {point}
              </li>
            ))}
          </ul>
          <MoreLink href={more.href}>{more.label}</MoreLink>
        </div>
      </div>
    </section>
  );
}

const STATUS = [
  {
    title: "Works today, on testnet",
    items: [
      "Stellar testnet, or a private network on your own computer",
      "XLM and issued Stellar assets",
      "One W address per customer and vault",
      "Ledger, exceptions, and reconciliation when you start it",
      "Dashboard, REST API and signed webhooks",
      "TypeScript SDK, from the source code",
    ],
  },
  {
    title: "Planned",
    items: [
      "M addresses and memos, for wallets that cannot pay W addresses",
      "Matching an unknown deposit to a customer by hand",
      "Reconciliation on a schedule, with alerts",
      "CSV exports",
      "The SDK on npm",
      "Mainnet, after independent security reviews",
    ],
  },
];

export default function ProductPage() {
  return (
    <>
      <PageIntro title="From a payment on Stellar to a balance you can prove">
        <p>
          Centrava does the work between the blockchain and your own system: it says whose deposit arrived, keeps the
          accounts, and shows your team what needs attention.
        </p>
      </PageIntro>

      <Container className="pb-8">
        <ProductShot
          first
          name="deposits"
          width={2560}
          height={1400}
          alt="The Centrava deposits page: a table of payments with their customer, amount, status and destination."
          caption="The deposits page, with example data."
        />
      </Container>

      <Container className="py-8 md:py-12">
        <Feature
          id="addresses"
          title="An address for every customer"
          points={[
            "New addresses are free and instant: nothing is created on the network",
            "Customer numbers are random, so they do not show how many customers you have",
            "A disabled address is never given to someone else",
          ]}
          more={{ href: docsUrl("/concepts/routing-strategies"), label: "How deposit addresses work" }}
        >
          <p>
            All your customers pay into one vault, a contract that you own. Each has their own address for it, with
            their number inside. To the person paying, it is one ordinary address to copy.
          </p>
        </Feature>

        <Feature
          id="ledger"
          title="A ledger that explains itself"
          points={[
            "Every entry sums to zero for each asset, and the database refuses one that does not",
            "Entries are never changed or deleted; a correction is a new entry",
            "Amounts are whole units of the asset and are never rounded",
          ]}
          more={{ href: docsUrl("/concepts/ledger"), label: "Read about the ledger" }}
        >
          <p>
            Accountants have written every movement twice for centuries: where the value is, and whom it belongs to.
            Centrava does the same for every deposit, and for money that leaves your vault.
          </p>
        </Feature>

        <Feature
          id="reconciliation"
          title="The ledger, checked against the network"
          points={[
            "Compares each vault and asset at one known moment on the network",
            "The tolerance is zero: one unit of difference is a difference",
            "If the comparison could not be made, it says so and never reports “matched”",
          ]}
          more={{ href: docsUrl("/concepts/reconciliation"), label: "Read about reconciliation" }}
        >
          <p>
            A tidy ledger can still be wrong. Reconciliation compares it with the balance that the Stellar network
            reports for your vault. Start it from the dashboard or the API.
          </p>
        </Feature>

        <Feature
          id="exceptions"
          title="One list of what needs a person"
          points={[
            "Payments without a known customer, tokens you do not accept, reconciliation differences",
            "Webhooks that could not be delivered",
            "Notes and status changes stay with the exception, with who made them and when",
          ]}
          more={{ href: docsUrl("/guides/unmatched-deposits"), label: "Handle an unmatched deposit" }}
        >
          <p>
            Most deposits need nobody. The rest should not hide in a log file. Centrava opens an exception with the
            evidence, and it stays on the list until someone resolves it.
          </p>
        </Feature>

        <Feature
          id="webhooks"
          title="Your systems stay up to date"
          points={[
            "Each message is signed, so your server can check who sent it",
            "Up to 7 more tries over about 27 hours when your server is down",
            "Every attempt is on record, and you can send any event again",
          ]}
          more={{ href: docsUrl("/guides/webhooks"), label: "Receive webhooks" }}
        >
          <p>
            When a deposit is credited, an exception opens or a reconciliation ends, Centrava tells your server. You do
            not have to keep asking.
          </p>
        </Feature>

        <Feature
          id="team"
          title="The right access for each person"
          points={[
            "Five roles: owner, admin, developer, operator and viewer",
            "Two-factor authentication, which an organization can require of everyone",
            "An audit log of who changed what",
          ]}
          more={{ href: "/security", label: "Read about security" }}
        >
          <p>
            Finance, support and engineering work in the same place and see the same numbers. Each person can do what
            their role allows, and nothing else.
          </p>
        </Feature>
      </Container>

      <Section id="status" raised>
        <Heading>What works today, and what comes next</Heading>
        <Prose className="mt-6">
          <p>Centrava is in early development. Use it to build and test, not with real money.</p>
        </Prose>
        <div className="mt-12 grid gap-x-16 gap-y-10 md:grid-cols-2">
          {STATUS.map(({ title, items }) => (
            <div key={title}>
              <h3 className="text-[1.125rem] font-semibold tracking-[-0.01em]">{title}</h3>
              <ul className="mt-4 border-t border-medium">
                {items.map((item) => (
                  <li key={item} className="border-b border-subtle py-3 text-[1rem] leading-6 text-secondary">
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <div className="mt-10 flex flex-wrap gap-3">
          <SiteButton href="/sign-up">Create account</SiteButton>
          <SiteButton href={`${REPOSITORY_URL}/blob/main/docs/plan/implementation-plan.md`} variant="secondary">
            Read the full roadmap
          </SiteButton>
        </div>
      </Section>
    </>
  );
}
