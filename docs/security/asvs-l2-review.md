# Internal security review (OWASP ASVS 5.0, level 2)

> **Date:** 2026-12-26 · **Commit reviewed:** `77f4a44` and the fixes made from it (P10-T03)
> **Scope:** the code in this repository, run locally. Hosting does not exist yet.
> **This is our own review, not an audit.** Nobody independent has tested Centrava. An external
> penetration test and a contract review are required before mainnet (P12).

## 1. How it was done

1. All 253 requirements of levels 1 and 2 of [OWASP ASVS 5.0.0](https://github.com/OWASP/ASVS/tree/master/5.0)
   against the code, the running application and the installed versions of the libraries.
2. Every row of the [threat model](threat-model.md) against the code that is meant to stop it.
3. The rights of each database role, read from a migrated database.
4. Known vulnerabilities in npm and Rust packages; open CodeQL and Scorecard alerts.

**Result:** no open critical or high finding. Eleven findings were fixed. What is not met is listed in §4,
with the task that will close it or the reason we accept it.

A second review followed on 2026-12-28: §5.

## 2. Findings and fixes

| # | Severity | Finding | Fix | Checked by |
|---|---|---|---|---|
| F1 | High | The dashboard and website sent **no security headers**, although our document said they did. Another site could show the dashboard in a frame (clickjacking), and nothing stood behind React's escaping | Content-Security-Policy with a new nonce per request, `frame-ancestors 'none'`, HSTS and the usual headers (`apps/web/proxy.ts`, `lib/security-headers.ts`); a policy for the documentation | `proxy.test.ts`; every browser test fails when a page breaks the policy |
| F2 | High | Known vulnerabilities in dependencies: 1 critical, 6 high. One package with a high one (axios) is installed in production, where our code does not load it; the others are build tools | Fixed versions through `overrides` in `pnpm-workspace.yaml` | `pnpm audit`, OSV |
| F3 | High | **No vulnerability scan ran**, although our documents said so, so F2 would have stayed unseen | `dependencies.yml`: OSV-Scanner over both lockfiles, daily and on every lockfile change | the workflow |
| F4 | Medium | A one-time code of 2FA could be used again while valid (up to 90 s), for example by a phishing page | Each code is claimed once in the database, also under concurrent requests (`one-time-codes.ts`) | `auth-flow.test.ts` |
| F5 | Medium | The API accepted Better Auth's `trustDevice`, which skips 2FA for 30 days. The dashboard never offered it; a stolen code could have | Removed from every request | `auth-flow.test.ts` |
| F6 | Medium | `smtp://` encrypted only if the server offered it. Someone in between could remove the offer and read reset links | Production refuses to send without TLS | `email-sender.test.ts` |
| F7 | Medium | Request logs named the dashboard's server as the client, and not who asked. After a leak nobody could have told what a key did (runbook RB-06 relies on it) | Client address, organization and actor on every request line, refused ones included; one line per security event | `auth-flow.test.ts` |
| F8 | Low | Password hashes used about a third of the work OWASP recommends (the library's default) | scrypt N=2^15, r=8, p=3; older hashes still work | `password-hash.test.ts` |
| F9 | Low | Production accepted `http://` for its public addresses (the session cookie would not be `Secure`) and for the RPC (whoever changes its answers invents deposits) | The API, indexer and worker refuse to start | `env.test.ts` |
| F10 | Low | A password such as `Centrava2026!` was accepted | Passwords made mostly of our name, the person's name or address are refused | `password-breach.test.ts` |
| F11 | Low | Errors of the dashboard's proxy linked to a domain we do not own | `about:blank`, as RFC 9457 suggests | `api-proxy.test.ts` |

Checked and found right: tenant isolation (forced row-level security on every tenant table; the API's
role cannot read sessions, passwords or raw chain events), the ledger (no role may update or delete an
entry), the five `SECURITY DEFINER` functions (fixed `search_path`, not public), webhook requests to
internal addresses, API key handling, cross-site requests, SQL (parameters only), and the vault contract's
compiled dependencies.

**CodeQL alerts** open on this date were read one by one. None is a vulnerability: SHA-1 is what Have I Been
Pwned uses, API keys are 256-bit random (no slow hash needed), the length of an amount is checked before
its pattern runs, and the others are in scripts, the example or the spike.

## 3. Result per chapter

Met: checked in the code or by a test. Not applicable: Centrava does not have the feature.

| Chapter | Requirements | Met | Not applicable | Open (§4) |
|---|--:|--:|--:|--:|
| V1 Encoding and sanitization | 27 | 14 | 13 | 0 |
| V2 Validation and business logic | 11 | 11 | 0 | 0 |
| V3 Web frontend | 19 | 16 | 1 | 2 |
| V4 API and web service | 10 | 1 | 6 | 3 |
| V5 File handling | 9 | 0 | 9 | 0 |
| V6 Authentication | 35 | 24 | 8 | 3 |
| V7 Session management | 18 | 13 | 3 | 2 |
| V8 Authorization | 7 | 7 | 0 | 0 |
| V9 Self-contained tokens | 7 | 5 | 2 | 0 |
| V10 OAuth and OIDC | 29 | 0 | 29 | 0 |
| V11 Cryptography | 14 | 13 | 1 | 0 |
| V12 Secure communication | 9 | 1 | 1 | 7 |
| V13 Configuration | 13 | 12 | 0 | 1 |
| V14 Data protection | 9 | 9 | 0 | 0 |
| V15 Secure coding | 13 | 12 | 0 | 1 |
| V16 Logging and errors | 16 | 14 | 0 | 2 |
| V17 WebRTC | 7 | 0 | 7 | 0 |
| **Total** | **253** | **152** | **80** | **21** |

Not applicable: 1.2.6 to 1.2.8, 1.3.1, 1.3.4, 1.3.5, 1.3.7 to 1.3.10, 1.4.1, 1.4.3, 1.5.1 (no LDAP, XPath, LaTeX,
rich text, SVG or templates from users, JNDI, memcache or XML; memory-safe languages) · 3.5.5 (no
`postMessage`) · 4.3, 4.4 (no GraphQL, no WebSockets) · V5 (no uploads) · 6.4.1, 6.6, 6.8 (no initial
passwords, no codes by phone or email, no other identity providers) · 7.1.3, 7.4.2, 7.6.1 (no single sign-on;
accounts cannot be disabled or deleted yet) · 9.2.3, 9.2.4 (one service issues and reads the tokens) · V10 ·
11.4.4 (no keys made from passwords) · 12.1.3 (no client certificates) · V17.

## 4. What is open

**Can only be done with a host (P10-T04, P10-T05, P10-T08).** These are conditions for going online:

| Requirement | What is needed |
|---|---|
| 12.1.1, 12.1.2, 12.2.1, 12.2.2 | TLS 1.2 or newer with a public certificate in front of web and API, nothing over plain http |
| 12.3.1, 12.3.3, 12.3.4 | Encryption between the services and to the database, unless all of them run on one machine on a private container network (the self-hosted setup does) |
| 4.1.2 | The API's address answers only over https and does not redirect from http. Prepared and tested: the self-hosted setup (P10-T06) |
| 4.1.3 | The proxy in front **replaces** `X-Forwarded-For`; `TRUST_PROXY` lists only our own servers. Prepared and tested with Caddy (P10-T06) |
| 4.2.1 | One maintained proxy in front that rejects ambiguous requests (request smuggling) |
| 13.3.1 | Secrets in the host's secret store, not in files next to the code |
| 16.4.2, 16.4.3 | Logs copied to a second place that the application cannot change. Not part of P10-T05: it needs the host |
| 15.1.2 | A list of all components (SBOM) with each release |

**Accepted for the testnet**, to look at again before mainnet:

| Requirement | Today | Why we accept it |
|---|---|---|
| 6.3.3 2FA for everybody | Available to all; an organization can require it | No real money yet. Mainnet must require it (P12) |
| 6.5.2 Backup codes stored hashed | Stored encrypted, key outside the database | The library offers no hashing; a database dump alone does not reveal them |
| 6.5.5 Links by email valid for 10 minutes | 1 hour, usable once | Email is often late; the link needs access to the mailbox |
| 3.3.3 `__Host-` cookie names | `__Secure-` | The library sets the prefix. Matters only if somebody else controls a sibling subdomain |
| 3.5.4 One host name per application | The documentation shares the website's | Its content is only ours, and its server never receives the cookie (ADR-0022) |
| 7.2.4 A new sign-in ends the old session | It starts a new one; the old one ends after its time, or in Settings → Security | Shown to the person and can be ended there |
| 7.4.5 Administrators can end anybody's sessions | Only by deleting rows in the database | Few users; a command follows with P11 |

## 5. Second review before going online (2026-12-28)

**How:** every source file of the API, indexer, worker, packages, dashboard server, scripts and self-hosted setup was read
again, asking what somebody with a free account, or none, could do. New tests send hostile values to every parameter, field
and header of the API contract and to every sign-in endpoint (`extreme-input.test.ts`). Each finding was first shown by a
failing test, except F20, which was checked by hand. Still our own review, not an audit.

| # | Severity | Finding | Fix | Checked by |
|---|---|---|---|---|
| F12 | High | A fallback RPC of **another network** was believed until its first error. It could move the cursor past real deposits or report a false discrepancy | Each RPC proves its network passphrase before its first answer is used (`network-guard.ts`) | `network-guard.test.ts` |
| F13 | High | When a database query failed, its values went to the log: **session and password-reset tokens**, email addresses. Better Auth also printed them to the console | One error format for all logs, without query values, row contents or addresses (`safe-error.ts`); Better Auth logs through it | `safe-error.test.ts`, `auth-failures.test.ts` |
| F14 | Medium | The time a sign-up or reset took showed whether an account exists, and both waited for the mail server | Emails are sent after the answer (`email-outbox.ts`) | `abuse-limits.test.ts` |
| F15 | Medium | Anyone could fill a stranger's mailbox with our emails, also by inviting and cancelling in a loop | 5 emails per kind and address, then one per 12 minutes; 50 invitations per organization and day | `email-outbox.test.ts`, `abuse-limits.test.ts` |
| F16 | Medium | One free account could create unlimited organizations and vault registrations, each costing RPC requests | 5 organizations per owner, 25 vaults per environment | `abuse-limits.test.ts` |
| F17 | Medium | After sign-in, `?next=/.//evil.example` led to another website | The path is checked after the browser's own normalization | `navigation.test.ts` |
| F18 | Medium | With IPv6 one computer has 2^64 addresses, so our limits per address did not hold | Addresses are grouped by /64 | `client-key.test.ts` |
| F19 | Low | Expired sessions stayed for ever, with address and browser | Deleted every day | `housekeeping.test.ts` |
| F20 | Low | `BACKUP_KEEP=0` deleted every backup, the new one included | Refused, nothing is deleted | by hand |
| F21 | Low | Over 150 kinds of hostile input gave a server error (NUL characters, IDs that are none, dates outside the years 1 to 9999), and two people taking one URL name at once | 400 with the reason; 409 | `extreme-input.test.ts`, `auth-failures.test.ts` |
| F22 | Low | Names had no maximum in Better Auth's own endpoints, which also stored fields we never use | Same rules as our API; unused fields refused | `abuse-limits.test.ts` |
| F23 | Low | Five advisories in development tools | Newer versions, two `overrides` | `pnpm audit` |

Also fixed: a webhook endpoint that was switched on again after a long failure was switched off within the hour.

**Left as they are.** The limit of 5 organizations is counted before the new one is stored, so requests at the same moment can
pass it by a few. The open CodeQL alerts concern the example shop, a script and the spike; none is reachable by a stranger.

## 6. For the repository's owner

Settings on GitHub that code cannot change: protect `main` against force-pushes and deletion, switch on
Dependabot alerts, and install the Renovate app (its configuration is ready).
