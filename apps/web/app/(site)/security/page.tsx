// Only what the code does today. Sources: docs/security/security-architecture.md and SECURITY.md.
import type { Metadata } from "next";
import { Heading, PageIntro, Prose, Rows, Section, SiteButton, TextLink } from "../../../components/site/parts";
import { docsUrl, REPOSITORY_URL } from "../../../lib/env";

export const metadata: Metadata = {
  title: "Security",
  description:
    "Centrava never holds keys that move funds. How it protects your records, what has not been reviewed yet, and how to report a problem.",
};

const MONEY = [
  {
    title: "No keys that move money",
    text: "You deploy the vault with your own keys. Centrava stores its address and reads what happens to it. There is no secret key to steal from us.",
  },
  {
    title: "Fake tokens do not count",
    text: "Anyone can write a contract that claims to have sent you money. Centrava works out each token’s official contract address itself, and ignores what any other contract says.",
  },
  {
    title: "A ledger nobody can edit",
    text: "The database refuses to change or delete an entry, and refuses one that does not balance. This also holds for Centrava’s own services.",
  },
  {
    title: "Evidence for every deposit",
    text: "The network’s original record is stored before anything is calculated from it, so each balance can be traced back to its payments.",
  },
];

const ACCESS = [
  {
    title: "Organizations are kept apart",
    text: "The database itself limits every request to one organization’s records. A mistake in one page cannot show you another organization’s data.",
  },
  {
    title: "Signing in",
    text: "Passwords have at least 12 characters and are refused if they appear in known data breaches. Two-factor authentication is available to everyone, and an organization can require it.",
  },
  {
    title: "Sensitive changes ask again",
    text: "Creating an API key, inviting someone or changing a role needs a fresh sign-in, even in an open session.",
  },
  {
    title: "Secrets",
    text: "An API key is shown once, and only a hash of it is stored. Webhook secrets are stored encrypted.",
  },
  {
    title: "A record of changes",
    text: "The audit log shows who changed what and when. Entries can be added but not altered.",
  },
];

export default function SecurityPage() {
  return (
    <>
      <PageIntro title="Centrava cannot move your money">
        <p>
          You keep the keys to your vault. Centrava only reads what happens there and keeps the records, so it cannot
          spend what your vault holds, even if someone breaks into it.
        </p>
      </PageIntro>

      <Section raised>
        <Heading>What has not been checked yet</Heading>
        <Prose className="mt-6">
          <p>
            Centrava is in early development. Neither the software nor the vault contract has had an independent
            security audit, and we hold no security certificates. Mainnet stays switched off until both have been
            reviewed.
          </p>
          <p>
            Until then, use test assets only. The code is public, so you can{" "}
            <TextLink href={REPOSITORY_URL}>read it yourself</TextLink>.
          </p>
        </Prose>
      </Section>

      <Section>
        <Heading>How your money is protected</Heading>
        <div className="mt-10">
          <Rows rows={MONEY} />
        </div>
      </Section>

      <Section className="pt-0 md:pt-0">
        <Heading>How your records are protected</Heading>
        <div className="mt-10">
          <Rows rows={ACCESS} />
        </div>
      </Section>

      <Section raised>
        <Heading>Found a problem? Tell us privately</Heading>
        <Prose className="mt-6">
          <p>
            Please do not open a public issue. GitHub sends a private report to the maintainers. We aim to answer within
            72 hours, and to give a first assessment within 7 days.
          </p>
          <p>Never include real secret keys or other people’s data. There is no bug bounty at this time.</p>
        </Prose>
        <div className="mt-8 flex flex-wrap gap-3">
          <SiteButton href={`${REPOSITORY_URL}/security/advisories/new`}>Report a vulnerability</SiteButton>
          <SiteButton href={`${REPOSITORY_URL}/blob/main/SECURITY.md`} variant="secondary">
            Read the security policy
          </SiteButton>
        </div>
        <p className="mt-8 text-[1rem] text-secondary">
          Setting up your own vault? Read{" "}
          <TextLink href={docsUrl("/guides/deploying-a-vault")}>who should hold which key</TextLink>.
        </p>
      </Section>
    </>
  );
}
