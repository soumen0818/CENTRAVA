import type { Metadata } from "next";
import { Heading, PageIntro, Prose, Rows, Section, SiteButton, TextLink } from "../../../components/site/parts";
import { REPOSITORY_URL } from "../../../lib/env";

export const metadata: Metadata = {
  title: "About",
  description:
    "Why Centrava exists, the principles behind it, and how to take part. An open-source project, starting with Stellar.",
};

const PRINCIPLES = [
  {
    title: "Correct before fast",
    text: "Being right most of the time is not enough for money. When Centrava is not sure, it stops and says so.",
  },
  {
    title: "Show the evidence",
    text: "You should not have to trust a number. Every balance leads back to its entries, and every entry to a record on the network.",
  },
  {
    title: "Your funds, your keys",
    text: "Keeping accounts does not require holding the money. Centrava does the first and stays away from the second.",
  },
  {
    title: "Say what is not finished",
    text: "We publish what works, what does not, and what nobody has reviewed yet. You should not have to find out on your own.",
  },
];

export default function AboutPage() {
  return (
    <>
      <PageIntro title="The accounts behind every deposit should be open to check">
        <p>
          Centrava is an open-source project. It builds the part between a blockchain and a company’s own books, so that
          each business does not have to build it again.
        </p>
      </PageIntro>

      <Section raised>
        <div className="grid gap-x-16 gap-y-8 md:grid-cols-2">
          <Heading>Why we are building it</Heading>
          <Prose>
            <p>
              A business that takes deposits on a blockchain soon needs the same set of tools: a way to tell customers
              apart, a program that watches the network, a ledger, messages to its other systems, and a daily check that
              the numbers agree.
            </p>
            <p>
              Each of these is easy to build badly. Mistakes mean a customer credited twice, a deposit that nobody can
              find, or a balance that no one can explain. Building them well takes months, and has nothing to do with
              what the business actually sells.
            </p>
            <p>We think this work should be done once, carefully, and in public.</p>
          </Prose>
        </div>
      </Section>

      <Section>
        <Heading>What we hold ourselves to</Heading>
        <div className="mt-10">
          <Rows rows={PRINCIPLES} />
        </div>
      </Section>

      <Section raised>
        <div className="grid gap-x-16 gap-y-8 md:grid-cols-2">
          <Heading>Why Stellar comes first</Heading>
          <Prose>
            <p>
              Stellar is made for payments. A payment is final within seconds, fees are low, and digital dollars such as
              USDC are issued directly on it.
            </p>
            <p>
              Its Protocol 30 added addresses that carry a customer number. One vault can now serve every customer
              without a contract for each, and that is what Centrava builds on.
            </p>
          </Prose>
        </div>
      </Section>

      <Section>
        <div className="grid gap-x-16 gap-y-8 md:grid-cols-2">
          <Heading>Where it stands, and how to join in</Heading>
          <div className="flex flex-col gap-8">
            <Prose>
              <p>
                Centrava works on Stellar’s test network and is in early development. It is not ready for real money.{" "}
                <TextLink href="/product#status">See what works today</TextLink>.
              </p>
              <p>
                All of the work happens in public on GitHub: the code, the plan, and the reasons for each decision.
                Questions, ideas and bug reports are welcome there, and so is code.
              </p>
            </Prose>
            <div className="flex flex-wrap gap-3">
              <SiteButton href={REPOSITORY_URL}>Visit the project on GitHub</SiteButton>
              <SiteButton href={`${REPOSITORY_URL}/issues`} variant="secondary">
                Ask a question
              </SiteButton>
            </div>
          </div>
        </div>
      </Section>
    </>
  );
}
