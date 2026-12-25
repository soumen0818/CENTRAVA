// The Terms of Service. When the meaning changes, change LEGAL_VERSION in @centrava/schemas too: the
// version is stored with every sign-up (ADR-0023).
import type { Metadata } from "next";
import { LegalPage, type LegalSection, SupportLink } from "../../../components/site/legal-page";
import { TextLink } from "../../../components/site/parts";
import { REPOSITORY_URL } from "../../../lib/env";

export const metadata: Metadata = {
  title: "Terms of Service",
  description: "The rules for using Centrava: a test service without real money, your keys, your customers’ data.",
};

const SECTIONS: readonly LegalSection[] = [
  {
    id: "agreement",
    title: "This agreement",
    body: (
      <>
        <p>
          These terms are an agreement between you and the operator of Centrava (“Centrava”, “we”). They cover this
          website, the dashboard, the API and the documentation at this address (the “Service”).
        </p>
        <p>
          You accept them when you create an account. If you use the Service for a company or another organization, you
          confirm that you may accept these terms on its behalf; “you” then means that organization as well. You must be
          at least 18 years old.
        </p>
      </>
    ),
  },
  {
    id: "service",
    title: "What the Service does",
    body: (
      <>
        <p>
          Centrava reads payments on the Stellar network, matches them to the customers of a business, records them in a
          ledger, sends notifications and compares the ledger with the network.
        </p>
        <p>
          <strong>It is a test service.</strong> It works on Stellar’s test network, where assets have no value. It is
          in early development, and neither the software nor the vault contract has had an independent security audit.
          Do not use it for real money, and do not rely on it as the only record of your business.
        </p>
      </>
    ),
  },
  {
    id: "custody",
    title: "No custody and no financial services",
    body: (
      <>
        <p>
          We never hold, receive or move your assets or those of your customers. You deploy your vault yourself and keep
          its keys. We do not have them and cannot restore them, stop a transaction or reverse one.
        </p>
        <p>
          We are not a bank, payment institution, exchange, custodian, broker or adviser. Nothing in the Service is
          financial, legal, tax or accounting advice.
        </p>
      </>
    ),
  },
  {
    id: "account",
    title: "Your account",
    body: (
      <ul>
        <li>Give correct information and keep it up to date. One person uses one account; do not share it.</li>
        <li>
          Keep your password, second factor and API keys secret. You are responsible for what happens with them. If you
          think that someone else has one, revoke it and tell us at once.
        </li>
        <li>
          Owners and administrators of an organization decide who joins it and what each member may do. You are
          responsible for the members you invite.
        </li>
      </ul>
    ),
  },
  {
    id: "acceptable-use",
    title: "Acceptable use",
    body: (
      <>
        <p>You may not use the Service to:</p>
        <ul>
          <li>break the law, including rules on sanctions, money laundering and fraud;</li>
          <li>enter an account, organization or system that is not yours, or try to;</li>
          <li>
            overload or disturb the Service, or get around its limits. (Testing its security is welcome on your own copy
            of the software; see the{" "}
            <TextLink href={`${REPOSITORY_URL}/blob/main/SECURITY.md`}>security policy</TextLink>.)
          </li>
          <li>send webhooks to servers that you do not control;</li>
          <li>present test payments or test balances to anyone as real money.</li>
        </ul>
      </>
    ),
  },
  {
    id: "customer-data",
    title: "Your data and your customers’ data",
    body: (
      <>
        <p>
          What you and your systems enter stays yours. You allow us to store and process it as far as this is needed to
          provide the Service.
        </p>
        <p>
          You decide which data about your own customers you send us, so you are responsible for having the right to do
          so and for telling them. Send as little as possible: an ID from your own system is enough. Do not send
          identity documents, card numbers or other sensitive data. While the Service is a test, do not send data about
          real customers at all.
        </p>
        <p>
          Our <TextLink href="/privacy">Privacy Policy</TextLink> explains how we handle personal data.
        </p>
      </>
    ),
  },
  {
    id: "network",
    title: "The Stellar network",
    body: (
      <p>
        We do not run or control the Stellar network. Transactions on it are public and final. The test network is reset
        from time to time, and everything on it is then gone. Addresses, tokens and vaults on it can stop working
        without notice.
      </p>
    ),
  },
  {
    id: "software",
    title: "The software and its licences",
    body: (
      <p>
        Centrava is <TextLink href={REPOSITORY_URL}>open source</TextLink>. The code has its own licences, and these
        terms do not limit the rights they give you. Someone who runs their own copy is the operator of that copy: we
        are not responsible for it, and these terms do not cover it. The name Centrava and its logo are not part of the
        code licences.
      </p>
    ),
  },
  {
    id: "changes-to-service",
    title: "Changes, interruptions and the end",
    body: (
      <>
        <p>
          The Service is free of charge at this time. We do not promise that it is always available. We may change it,
          limit it, delete test data or stop it. Where we can, we will tell you beforehand.
        </p>
        <p>
          You may stop at any time and ask us to close your account by writing to <SupportLink />. We may suspend or
          close an account that breaks these terms, endangers the Service or others, or that the law requires us to
          close.
        </p>
      </>
    ),
  },
  {
    id: "warranty",
    title: "No warranty",
    body: (
      <p>
        The Service is provided “as is” and “as available”. As far as the law allows, we give no warranty of any kind,
        express or implied, including that it is free of errors, that records are complete, or that it suits a certain
        purpose.
      </p>
    ),
  },
  {
    id: "liability",
    title: "Limits of liability",
    body: (
      <>
        <p>
          As far as the law allows, we are not liable for indirect or consequential damage, or for lost profit, data,
          assets or business, that comes from using the Service or from not being able to use it.
        </p>
        <p>
          Nothing in these terms limits liability that cannot be limited by law, such as for intent or gross negligence,
          or the rights that consumers have by law.
        </p>
      </>
    ),
  },
  {
    id: "changes-to-terms",
    title: "Changes to these terms",
    body: (
      <p>
        We may change these terms. The date at the top names the version, and we store which version you accepted. If a
        change matters to you, we will tell you by email or in the dashboard before it applies. If you do not agree, you
        can close your account.
      </p>
    ),
  },
  {
    id: "law",
    title: "Law and contact",
    body: (
      <>
        <p>
          The governing law and the place of jurisdiction will be named here, together with the operating company,
          before the public launch. If one part of these terms is not valid, the rest stays in force.
        </p>
        <p>
          Questions: <SupportLink />
        </p>
      </>
    ),
  },
];

export default function TermsPage() {
  return (
    <LegalPage
      title="Terms of Service"
      intro="In short: this is a test service without real money. You keep your keys, you are responsible for the data you send, and we give no guarantee that everything works."
      sections={SECTIONS}
    />
  );
}
