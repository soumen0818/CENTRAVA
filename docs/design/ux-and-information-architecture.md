# UX and Information Architecture

> **Status:** Proposed · **Related:** design-system.md, prd-mvp.md, spec §14
> **Change from spec:** one application shell with **grouped navigation** (Operations, Developers,
> Settings), instead of two switchable "workspaces". The spec itself warns against two
> disconnected products (§14). Grouping keeps one identity, permission and environment model,
> while each persona still finds their area immediately.

## 1. Application shell

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ ▲ TESTNET · test assets only · no real value                         [Docs ↗] │  ← environment band (testnet)
├───────────────┬──────────────────────────────────────────────────────────────┤
│ [C] Acme Pay ▾│  ⌘K Search deposits, customers, tx hash, address…   ◐  (SM)▾ │  ← top bar
│ Testnet  ▾    ├──────────────────────────────────────────────────────────────┤
│               │                                                              │
│ Overview      │   Page title                               [Primary action]  │
│               │   Short description of what this page is for.               │
│ OPERATIONS    │                                                              │
│ Deposits      │   ┌───────────────────── content ──────────────────────┐    │
│ Customers     │   │                                                     │    │
│ Balances      │   │                                                     │    │
│ Outflows      │   └─────────────────────────────────────────────────────┘    │
│ Reconciliation│                                                              │
│ Exceptions (3)│                                                              │
│               │                                                              │
│ DEVELOPERS    │                                                              │
│ Quick start   │                                                              │
│ Destinations  │                                                              │
│ API keys      │                                                              │
│ Webhooks      │                                                              │
│ Event log     │                                                              │
│               │                                                              │
│ SETTINGS      │                                                              │
│ Organization  │                                                              │
│ Members       │                                                              │
│ Security      │                                                              │
│ Audit log     │                                                              │
│ ─────────     │                                                              │
│ Indexer ● Healthy                                                            │
└───────────────┴──────────────────────────────────────────────────────────────┘
```

- Sidebar footer shows **indexer health** for the current network at all times. If the indexer
  is delayed or stopped, every financial page shows a `StaleDataNotice` ("Data current to ledger
  N, 4 min ago").
- Items the user cannot access are hidden. Actions the user cannot perform are disabled, with a
  tooltip explaining the required role. The server enforces regardless (spec §14.5).
- Landing page: developers see **Quick start** until the org's first credited deposit; everyone
  else sees **Overview**.

## 2. Sitemap and routes (`apps/web/app`)

```
(site)/ · product · developers · security · about      (the public website, ADR-0020)
(site)/terms · privacy   (linked from every auth page and accepted at sign-up, ADR-0023)
/docs/…                  (the documentation, served by apps/docs through apps/web, ADR-0022)
dashboard                (to the first organization, or to creating one)
(auth)/sign-in (with the two-factor step) · sign-up · forgot-password · reset-password
(onboarding)/onboarding/organization · invitations/[id]
(app)/[org]/[env]/
  onboarding              (testnet only: vault → first customer → first deposit)
  overview
  deposits · deposits/[id]
  customers · customers/[id]
  balances
  outflows · outflows/[id]
  reconciliation · reconciliation/[id]
  exceptions · exceptions/[id]
  developers/quick-start
  developers/destinations · developers/destinations/[id]
  developers/api-keys
  developers/webhooks · developers/webhooks/[id]
  developers/events · developers/events/[id]
  settings/organization · settings/members · settings/security · settings/audit-log
```

`[org]` (slug) and `[env]` (`testnet` | `mainnet`) in the URL make links shareable and
environment-explicit. A copied testnet link never opens mainnet data. Slugs are 2–48 lowercase
letters, digits or single hyphens, and the dashboard's own paths (`api`, `sign-in`, …) are reserved.

## 3. Key flows

### 3.1 Sign-up → first credited deposit (target < 15 min)

```mermaid
flowchart LR
  A[Sign up] --> B[Verify email] --> C[Create organization] --> D{Have a vault?}
  D -- No --> E[Deploy template<br/>copy pre-filled CLI commands] --> F
  D -- Yes --> F[Register destination C…<br/>select allowed assets]
  F --> G[Create first customer] --> H[Get W… deposit address]
  H --> I[Send test deposit<br/>built-in testnet helper or own wallet]
  I --> J[Watch live: detected → credited] --> K[Next: API key + webhook]
```

The three steps after creating the organization are one page, `/[org]/testnet/onboarding`. Progress
is not stored: it is read from the API (an active vault that accepts an asset, a customer with an
active address, a credited deposit). So it survives a reload, continues on another device or with
another member, and ticks steps done through the API. A step the member's role cannot do says so.

The link in the verification email verifies the address and lands on sign-in. An invited person
keeps their invitation through sign-up, the email and sign-in, then accepts it at
`/invitations/[id]`; only the invited address can open it.

The payment is one button, **Send test deposit** (testnet, vaults that accept XLM); the commands to pay it yourself
are folded away under it. The same button is in the quick start and on each address of a customer's page, where it
follows the payment until it is credited.

A setup card stays on Overview until the first deposit is credited.

### 3.2 Developer integration (spec §14.2)

Quick start page = a numbered guide with live state ticks:
1. Create an API key → `SecretReveal`
2. Make the first request (`GET /v1/whoami`), with the key read into the shell without showing it
3. Create a customer
4. Create a deposit address (the command has the real IDs filled in)
5. Send a test deposit
6. Add a webhook endpoint → send test event → see delivery
7. Verify signatures (snippet)

Each step shows ✓ automatically when the API sees it happen, except the last: only the developer's own
code can know that. The commands use cURL; the SDK takes their place when it is published (P9).

### 3.3 Operations: investigate an unmatched deposit

1. **Exceptions** (badge count) → filter `Unmatched deposit` → open.
2. Exception detail: why it is unmatched (e.g. "Routing ID 1002 is not allocated on this
   destination"), amount, asset, sender, tx hash, ledger and time, plus the evidence panel.
3. Helpful context: other deposits from the same sender address, and known customers who
   previously deposited from it. Shown as hints only, never auto-applied.
4. Actions by role: **Mark investigating**, **Add note**; Beta: **Attribute to customer**
   (reason required; approval above threshold) and **Mark for refund**.
5. Every action appears in the exception trail and in the audit log.

### 3.4 Reconciliation (spec §14.2)

1. **Reconciliation** → **Run reconciliation** → choose destination(s) and asset(s) (default:
   all).
2. Progress: "Reading on-chain balances at ledger N… waiting for indexer to reach N…
   comparing…"
3. Result card per destination and asset: on-chain, ledger, difference, components (customers,
   suspense, unclassified outflows), identity check.
4. A discrepancy links to its exception, and offers "Show deposits/outflows since last matched
   run".

## 4. Page specifications

Every data page MUST implement: **loading** (skeletons), **empty** (explains what will appear
and how to make it happen), **error** (message + request ID + retry), **stale** (indexer
behind), and **permission-limited** states.

| Page | Content | Primary actions |
|---|---|---|
| **Overview** | credited amount for the period with a chart, deposit and unmatched count; the last reconciliation as a small sum (network, ledger, difference); "Needs someone": open exceptions and undelivered webhooks; recent activity; onboarding checklist | Run reconciliation, View exceptions |
| **Deposits** | `DataTable`: time, customer, amount + asset, status, reconciliation badge, destination, tx hash. Filters: status, customer, asset, destination, date range, ledger range. Saved in URL. | Export CSV (Beta) |
| **Deposit detail** | Header: amount + asset + status. `EventTimeline` (on-chain at ledger N → detected → attributed/unmatched → credited → webhook delivered → reconciled). Attribution panel (address, strategy, routing ID, customer). Evidence panel. Ledger entry (postings). Webhook deliveries. Reconciliation status. | Open exception, Copy JSON, View in explorer |
| **Customers** | table: external ref, display name, addresses count, balances (top assets), last deposit | Create customer |
| **Customer detail** | profile, deposit addresses (with copy and QR code), balances per asset, deposits, ledger entries | Create deposit address, Disable address |
| **Balances** | per destination and asset: on-chain (last read), ledger holdings, customer liabilities, suspense, unclassified outflows, last reconciled | Run reconciliation |
| **Outflows** | table: time, destination, to address, amount, classification | Classify (Beta) |
| **Reconciliation** | runs table: time, scope, snapshot ledger, result, by whom | Run reconciliation |
| **Exceptions** | queue: severity, type, title, age, status, assignee (Beta). Default filter: open | Mark investigating / resolve / dismiss |
| **Destinations** | list + detail: address, kind, allowed assets, status, deposit count, watch status | Add destination, Edit allow-list, Pause allocation |
| **API keys** | name, prefix…last4, environment, permissions, created by, last used | Create key, Revoke |
| **Webhooks** | endpoints list; detail = config, secret rotation, delivery log with attempts | Add endpoint, Send test, Retry |
| **Event log** | all events (type, object, time), JSON viewer, "deliveries" tab | Resend to endpoint |
| **Members** | members, roles, pending invitations | Invite, Change role, Remove |
| **Security** | 2FA enrolment, require 2FA (org), active sessions | Revoke session |
| **Audit log** | actor, action, target, time, IP; filters | Export (Beta) |

**Built in P7-T05:** Overview, Deposits, Deposit detail, Customers, Customer detail, Balances,
Outflows and Outflow detail. Differences from the table above, on purpose:

- **Overview** totals are per asset and never added across assets.
- **Customers** lists ID, label, status and creation time. Address count, balances and last deposit
  would need a request per row, so they are on the customer's page. Search is by the exact ID.
- **Balances** shows the ledger's figures only. What the network holds is on the page of the last
  reconciliation, which it links to (P8-T05). Liabilities are per customer, not per destination.
- Date filters are whole UTC days, both ends included.
- An unknown or malformed filter in a URL is ignored *and reported*, so a list never looks complete
  when it is not.

**Website and sign-in (P9-T07):**

- The website has one header (Product, Developers, Security, About, Documentation; sign in, create account) and
  one footer on every page. Signed in, the header offers "Open dashboard" instead. Below 1024 px it is a drawer.
- It opens with the *matching board*: payments on the network on one side, ledger entries on the other, meeting at
  a line, down to a difference of zero. One payment has no known customer, because that happens. The board draws
  itself once and stands still with reduced motion. The sign-in pages show the same board.
- The logo on the sign-in pages heads the form, on the form's left edge, and leads to the website.
- No theme switcher on the website, sign-in or setup pages: they follow the system. The choice made in the
  dashboard counts only in the dashboard.
- Text rules: say what works today, name the limits on the same page, no superlatives, no claims about audits,
  customers or numbers that we cannot show. Pictures are real screens and say "example data".

**Redesign (P9-T06):**

- **Overview** answers three questions in this order: how much came in, does the ledger match the network, and
  what needs a person. It was six equal boxes, which answered none first.
- "24 hours", "7 days" and "30 days" are whole UTC hours and days, including the current one. The total and the
  chart cover the same time.
- **Filters** are one row instead of a form of six large fields. On a phone they open with a button.
- A record's page starts with a link back to its list.
- On an exception, "Resolve" comes first, because it is what the page is for.
- **The menu** starts with the logo. Organization and environment are one block; the testnet band above every page
  is what makes testnet unmistakable, so the switcher no longer repeats the amber.

**Built in P7-T06:** Quick start, Destinations, API keys, Webhooks and Event log, with details:

- A secret is shown in a dialog that cannot be closed until the person confirms they stored it. It is
  kept only in that dialog, never in the page's data cache.
- Creating a key needs a sign-in from the last 10 minutes. If it is older, the dialog asks for the
  password (and second factor) and continues with what was typed.
- One delivery opens over its page through `?delivery=wd_…`, so it can be linked to. "Resend to
  endpoint" is a retry of that delivery: same event, same `webhook-id`.
- "Only these events" with none chosen is refused: to the API, an empty list means every event.
- **Destinations** has no deposit count (a request per row); it links to the filtered deposits.

**Built in P7-T07:** Organization, Members, Security and Audit log, with details:

- Settings belong to the organization, not to an environment. The pages say so.
- What a role may not do is shown disabled with the reason, or left out when nothing on it applies.
  Only owners can touch owners, and the last owner cannot leave.
- **Security** is for everyone: their own two-factor, password and sessions. The rule for the whole
  organization can be changed by owners and admins who have two-factor themselves.
- The list of sessions needs a sign-in from the last 10 minutes. Until then the page offers to ask for
  the password; it never asks unprompted.
- A member kept out by the two-factor rule sets it up right there, instead of meeting a dead end.
- **Audit log** entries open to show everything recorded: what changed, address, client and request ID.

**Built in P8-T05:** Reconciliation, Reconciliation run, Exceptions and Exception detail, with details:

- A run that compared nothing says so, and that this is **not** a match. A difference is written in
  words ("The network holds 7 XLM more than the ledger records") above the figures.
- "Look at" links to the deposits and outflows since that *balance* last matched, also when that run
  found something wrong elsewhere. It reads at most 20 earlier runs, and says so when none matched.
- While a run is in progress the page explains what happens; it does not show the single steps of §3.4,
  because the API reports only "running".
- "Only these" with nothing chosen is refused, as for webhook events.
- **Exceptions** shows open and investigating ones by default; the filter also offers closed ones.
- Every exception type has a plain explanation and what to do now. It promises only what exists:
  assigning a deposit to a customer and marking it for refund are Beta, and the page says that the
  first is not possible yet. The hints of §3.3 (other payments from the same sender) are not built.
- Details with a key the page does not know are shown too. Amounts of an unknown token are in raw
  units, because guessing its decimals would show a wrong amount.
- Closing asks for a note and says that it is final. A closed exception still takes notes.

## 5. Content and copy guidelines

- **Plain language first, jargon second.** "Routing ID (muxed ID)", "Deposit address (W…,
  Soroban)". Add an ⓘ explanation for every protocol term on first appearance on a page.
- Never say "Success" for a deposit. Say **Credited**, and explain that it means added to the
  ledger (spec §14.5).
- Error messages say what happened, why, and what to do next. Include the request ID for support.
- Sentence case for all UI labels. No exclamation marks in financial contexts.
- Numbers: `125.0000000 USDC` (detail), `125 USDC` (list, trailing zeros trimmed, exact value in
  tooltip).
- Dangerous actions name the object and environment: "Revoke API key 'Backend prod' in
  **Testnet**?"

## 6. Responsive behaviour

Desktop-first (≥ 1280 px ideal, ≥ 1024 px supported). Below 1024 px the sidebar collapses to a
drawer. Tables hide their lesser columns (the record's page shows everything) and, on phones, combine
key ones, such as the customer under the time, or debit and credit in one column. Mobile is read-only friendly (check a
deposit, acknowledge an exception), and complex configuration is not optimised for it.

## 7. Keyboard shortcuts

`⌘K` / `Ctrl+K` opens the command menu: type a page's name, or paste an ID, hash or address. `Esc`
closes a menu, dialog or drawer, and focus returns to where it was. Everything else works with `Tab`,
arrow keys and `Enter`; the first `Tab` on a page offers "Skip to content".

Single-key shortcuts (`g d`, `/`, `j`/`k`, `?`) were planned and dropped in P7-T08. They misfire for
people who use speech input, so WCAG 2.1.4 requires a way to switch them off or change them. The
command menu reaches the same pages without that setting.
