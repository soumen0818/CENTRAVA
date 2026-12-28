// The Privacy Policy: only what the code really does. Sources: docs/architecture/data-model.md §4 and §6,
// docs/security/security-architecture.md. A change in what is stored changes this page in the same commit,
// and LEGAL_VERSION in @centrava/schemas (ADR-0023).
import type { Metadata } from "next";
import { LegalPage, type LegalSection, SupportLink } from "../../../components/site/legal-page";
import { TextLink } from "../../../components/site/parts";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description: "Which personal data Centrava stores, why, for how long, who receives it, and what you can ask for.",
};

const SECTIONS: readonly LegalSection[] = [
  {
    id: "scope",
    title: "Who this is about",
    body: (
      <>
        <p>
          This policy covers this website, the dashboard and the API at this address, run by the operator of Centrava
          (“we”). For your account data we decide how it is used and are responsible for it (the “controller”).
        </p>
        <p>
          For data that a business sends us about its own customers, that business decides. We only process it on its
          behalf (as a “processor”). If you are a customer of such a business, please ask them first.
        </p>
        <p>
          Centrava is open source. Whoever runs their own copy is responsible for the data in it. We do not receive any
          of it.
        </p>
      </>
    ),
  },
  {
    id: "what-we-store",
    title: "What we store",
    body: (
      <ul>
        <li>
          <strong>Your account:</strong> name, email address, whether the address is confirmed, and which version of the
          terms you accepted and when. Of your password we keep only a hash, from which it cannot be read. If you use
          two-factor authentication, its secret and backup codes are stored encrypted.
        </li>
        <li>
          <strong>Your sessions:</strong> when you signed in, your IP address, and the browser and system it reports.
        </li>
        <li>
          <strong>Your organization:</strong> its name, its members and their roles, and the email addresses of people
          who are invited.
        </li>
        <li>
          <strong>The audit log:</strong> who changed what and when, with email address, IP address and browser.
        </li>
        <li>
          <strong>Data about customers of a business:</strong> the ID that the business uses, and a name or notes if it
          sends them.
        </li>
        <li>
          <strong>Payments:</strong> addresses, amounts, times and transaction numbers, all read from the public Stellar
          network.
        </li>
        <li>
          <strong>Technical logs:</strong> the address, time, IP address and result of each request. Passwords, keys and
          sign-in cookies are left out.
        </li>
      </ul>
    ),
  },
  {
    id: "not-collected",
    title: "What we do not do",
    body: (
      <p>
        No advertising, no analytics or tracking services, no profiles, and no sale of data. The pages load nothing from
        other companies’ servers. We do not ask for identity documents, bank details or cards, and we never ask for the
        secret key of a wallet or vault.
      </p>
    ),
  },
  {
    id: "cookies",
    title: "Cookies and browser storage",
    body: (
      <>
        <p>We use only what the Service needs to work, so there is no cookie banner:</p>
        <ul>
          <li>
            <strong>Sign-in cookie:</strong> keeps you signed in. It ends when you sign out, after 7 days without use,
            and after 30 days at most.
          </li>
          <li>
            <strong>Two-factor cookie:</strong> exists for a few minutes while you enter a code.
          </li>
          <li>
            <strong>Theme:</strong> your choice of light or dark stays in your browser and is not sent to us.
          </li>
        </ul>
      </>
    ),
  },
  {
    id: "purposes",
    title: "Why we use the data",
    body: (
      <ul>
        <li>
          <strong>To provide the Service</strong> you signed up for: your account, your organization, its records and
          the emails that belong to them. The legal basis is our agreement with you.
        </li>
        <li>
          <strong>To keep it secure:</strong> sessions, audit log, limits on requests and technical logs. The legal
          basis is our legitimate interest, and yours, in a safe service.
        </li>
        <li>
          <strong>To meet legal duties</strong>, where a law requires us to keep or hand over something.
        </li>
      </ul>
    ),
  },
  {
    id: "recipients",
    title: "Who receives data",
    body: (
      <>
        <p>Only services that we need to run Centrava, and only what each one needs:</p>
        <ul>
          <li>
            <strong>Hosting and email providers</strong> store and deliver the data for us. They will be named here
            before the public launch.
          </li>
          <li>
            <strong>Have I Been Pwned</strong> helps us refuse passwords that are known from data leaks. It receives the
            first 5 characters of a hash of the password, never the password, your name or your email address.
          </li>
          <li>
            <strong>Servers of the Stellar network</strong> are asked about vaults and payments. They see addresses that
            are public anyway, and no names.
          </li>
          <li>
            <strong>Servers that you choose</strong> receive webhooks with the events of your organization.
          </li>
          <li>
            <strong>Members of your organization</strong> see its records, and in the audit log who did what.
          </li>
        </ul>
        <p>
          We give data to authorities only where the law obliges us. If a provider is in another country, we use the
          safeguards that the law requires for such transfers.
        </p>
      </>
    ),
  },
  {
    id: "blockchain",
    title: "The blockchain is public",
    body: (
      <p>
        Payments and addresses on Stellar are visible to everyone and cannot be deleted, by us or by anyone else. A
        deposit address contains a number that stands for a customer. The number says nothing about the person, but
        whoever knows whom it belongs to can see the payments to that address.
      </p>
    ),
  },
  {
    id: "retention",
    title: "How long we keep it",
    body: (
      <ul>
        <li>
          <strong>Account:</strong> until you ask us to delete it.
        </li>
        <li>
          <strong>Sessions:</strong> they end after 7 days without use, and after 30 days at most. One day later at
          most, their IP address and browser are deleted.
        </li>
        <li>
          <strong>Answers from your webhook servers:</strong> 90 days.
        </li>
        <li>
          <strong>Ledger, payments and audit log:</strong> without a time limit, because records of money must stay
          complete. Nobody can change them, not even we. If you ask for deletion, we remove what we can, and keep these
          entries only as long as there is a legal reason.
        </li>
      </ul>
    ),
  },
  {
    id: "security",
    title: "How we protect it",
    body: (
      <p>
        Organizations are separated inside the database itself, each part of the system can read only what it needs, and
        secrets are encrypted or hashed. No system is perfectly safe. If your data is affected by an incident, we will
        inform you and the authorities as the law requires. <TextLink href="/security">More about security</TextLink>
      </p>
    ),
  },
  {
    id: "rights",
    title: "Your rights",
    body: (
      <>
        <p>
          Depending on where you live, laws such as the GDPR in Europe or the Digital Personal Data Protection Act in
          India give you rights. You can ask us for a copy of your data, to correct or delete it, to limit or object to
          its use, or to hand it over in a common format.
        </p>
        <p>
          Write to <SupportLink /> from the address of your account. We answer within 30 days. You can also complain to
          the data protection authority where you live.
        </p>
      </>
    ),
  },
  {
    id: "children",
    title: "Children",
    body: <p>The Service is for businesses. Nobody under 18 may create an account.</p>,
  },
  {
    id: "changes",
    title: "Changes and contact",
    body: (
      <>
        <p>
          When this policy changes, the date at the top changes too. If the change matters to you, we will tell you by
          email or in the dashboard before it applies.
        </p>
        <p>
          Questions about your data: <SupportLink />
        </p>
      </>
    ),
  },
];

export default function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy Policy"
      intro="In short: we store what an account and exact records need, use no tracking or advertising, and sell nothing."
      sections={SECTIONS}
    />
  );
}
