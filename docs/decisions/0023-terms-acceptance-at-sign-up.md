# ADR-0023: Accepting the terms is part of the sign-up

- **Status:** Accepted (2026-12-25)
- **Date:** 2026-12-25

## Context
The website has Terms of Service and a Privacy Policy. Nobody may create an account without accepting them, and
later we must be able to show who accepted which version, and when.

## Decision
- One version for both texts, `LEGAL_VERSION` in `@centrava/schemas`: the date shown on the pages.
- The sign-up form has a box that is never ticked in advance. The person accepts the terms and confirms that they
  have read the privacy policy. Both links open in a new tab, so nothing typed is lost.
- The API decides: `POST /v1/auth/sign-up/email` without the version in force answers `400 TERMS_NOT_ACCEPTED`,
  before it looks at the address, so the answer never reveals whether an account exists.
- `users.terms_version` and `users.terms_accepted_at` are written with the account. The role `centrava_auth` has no
  `UPDATE` on them, and requests can neither set nor read them.

## Consequences
- A change in meaning needs a new `LEGAL_VERSION`. An open sign-up page then asks for a reload.
- Accounts from before have no version. There is no public deployment yet, so they are developers' accounts.
- People who already have an account are not asked again when the version changes. Before the first such change on
  a public deployment, the dashboard needs a page that asks them.
- The texts are drafts. Before a public launch they need the operator's name and address, the governing law, the
  hosting and email providers, a confirmed contact address, and a lawyer's review.

## Alternatives considered
- Only a sentence under the button ("By signing up you accept…"): common, but no clear act of acceptance.
- A row per acceptance in its own table: useful once people accept again; the audit trail can move there then.
