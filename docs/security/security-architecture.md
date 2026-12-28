# Security Architecture

> **Status:** Proposed · **Related:** threat-model.md, ADR-0009 (auth), spec §16
> **Baseline:** OWASP ASVS 5.0 level 2; the last review is in [asvs-l2-review.md](asvs-l2-review.md)
> (2026-12-26). OWASP API Security Top 10 reviewed per release.

## 1. Authentication

### 1.1 Dashboard users (Better Auth, ADR-0009)

Implemented in `apps/api/src/auth` (P5-T02) with Better Auth 1.7.32 under `/v1/auth`; the
verified behaviour behind each choice is in the verification log (V59).

- Email + password: 12–128 characters, hashed with **scrypt** (N=2^15, r=8, p=3, one of OWASP's
  recommended settings, stored with each hash; `password-hash.ts`). Any characters are allowed; a password
  made mostly of "centrava", "stellar", the person's name or email address is refused. The email
  address must be verified before the first session, and before creating an organization.
  Verification and password-reset links are valid for 1 hour. Sign-up answers the same way
  whether or not the address is already registered, and in the same time: emails are sent after the
  answer (`email/email-outbox.ts`), at most 5 per kind and address and then one per 12 minutes.
- **Accepting the terms is part of sign-up** (ADR-0023). The request must carry
  `acceptedTermsVersion`, equal to the current `LEGAL_VERSION`; otherwise the API answers 400
  `TERMS_NOT_ACCEPTED` before anything is stored. The user row keeps the version and the time, which
  no later request can change. (`apps/api/src/auth/terms-acceptance.ts`)
- **Breached passwords are refused** (NIST SP 800-63B) at sign-up, password change and reset
  (`PASSWORD_COMPROMISED`), using the Have I Been Pwned range API with k-anonymity: only the first
  5 characters of the password's SHA-1 hash are sent, with response padding requested; the match
  happens on our server. Approved by the founder on 2026-12-23 (third-party contact). Never
  checked at sign-in, where Better Auth hashes a dummy password for unknown emails (checking
  there would reveal which accounts exist). The call times out after 3 s; if HIBP is unreachable
  the password is accepted and a warning is logged, so an outage cannot lock people out.
  `PASSWORD_BREACH_CHECK=off` disables it (air-gapped deployments, tests).
  (`apps/api/src/auth/password-breach.ts`)
- TOTP 2FA (issuer "Centrava (testnet)" outside mainnet) with backup codes. The TOTP secret and
  the backup codes are stored **encrypted** with `BETTER_AUTH_SECRET` (Better Auth stores backup
  codes in plain text by default). Each code works **once**, also under concurrent requests
  (`one-time-codes.ts`), and "trust this device" is refused. 5 wrong codes lock 2FA verification for 15 minutes. The org
  setting `require_2fa` refuses members without 2FA on every request (`two_factor_required`,
  principal resolution, P5-T03); owners and admins change it with `PATCH /v1/organization`
  (P5-T12). The dashboard's Security page manages all of this, and a member who is refused sets up
  2FA on the page that says so, before the dashboard opens (P7-T07).
- Sessions: HTTP-only, `SameSite=Lax` cookie (`centrava.session_token`), `Secure` whenever the
  API runs on HTTPS; 7-day idle timeout (extended at most once a day), and a **30-day absolute
  timeout enforced by a database trigger** (`sessions_cap_lifetime`, migration 0016), because
  Better Auth has none. Sessions can be listed and revoked; a password reset revokes all sessions
  and a password change revokes all others (forced by our route handler, whatever the client
  sends).
- Only the dashboard origin (`APP_URL`) may use the cookie on state-changing requests, and
  redirect/callback URLs must point to it (Better Auth's `trustedOrigins`).
- Only the Better Auth endpoints we need are served; every other path under `/v1/auth` answers
  404 (`apps/api/src/auth/auth-endpoints.ts`, checked against the installed version by a test).
  Email change, account deletion, organization deletion and social sign-in are off.
- Better Auth uses its own database role, `centrava_auth`, which can reach only the identity
  tables (data-model §4.1). No other service can read password hashes, session tokens or 2FA
  secrets.
- Sensitive actions require **fresh authentication** (password or 2FA within the last 10 min):
  inviting a member, changing a role (ownership transfer included), removing a member, changing
  the organization's two-factor requirement, API key creation, webhook secret reveal/rotation,
  enabling mainnet (`reauthentication_required`, `apps/api/src/auth/fresh-authentication.ts`).
  Better Auth applies the same 10-minute rule to its own sensitive endpoints.
- Brute-force protection: Better Auth's rate limits per client address (sign-in and sign-up 3 per
  10 s; password reset and verification emails 3 per minute; other auth endpoints 100 per
  minute; reading the own session and organizations, which every dashboard page does, 1,000), counted per API process. The client address is taken from the connection (Express
  `req.ip`; behind proxies, only those listed in `TRUST_PROXY`). Our own token buckets come on top
  (P5-T06, api-guidelines §9): per API key, per member, per address on public routes, and per
  address for failed authentication (refused before any credential lookup once used up).
  Per-account sign-in limits are deliberately not used: anyone could lock a victim out by
  failing sign-ins for their email. The 12-character minimum, the breached-password check and
  2FA cover targeted guessing. IPv6
  addresses count per /64 network, which is what one customer gets. Limits are per API process until the API runs several replicas.
  Generic error messages ("invalid email or password").
- What Better Auth passes to the database unchecked is checked before it (`auth-input.ts`): IDs must be
  UUIDs, and text must be storable. Its errors go to our exception filter and its log lines to our logger.
- Expired sessions and one-time links are deleted every day (worker, `housekeeping.expired-sessions`).
- Every dashboard form is `method="post"`: a password submitted before the page's scripts have loaded
  must not end up in the URL, the history or a log (a browser test checks it without JavaScript).
  The signed-out pages send no `Referer`, because a reset link carries a token.
- Tokens in URLs never reach the logs: request logs keep query keys but not their values, and
  the reset link's token path and redirect `Location` are redacted (`@centrava/observability`).
- A person may be signed in on any number of devices; Settings → Security lists them all and ends any.
- Email: SMTP (`SMTP_URL`) in production, required there and sent only over TLS; in development the message, with its
  link, is written to the API log instead.
- Later: passkeys (WebAuthn), SSO/SAML for enterprise.

### 1.2 API keys (server-to-server)

| Property | Design |
|---|---|
| Format | `ck_{test\|live}_{publicId(8)}_{secret(43)}{checksum(6)}`, all base62: 8 random characters of public ID, 43 random characters of secret (≈ 256 bits, each drawn with `crypto.randomInt`), and the CRC32 of everything before it, so mistyped or made-up keys are rejected without a database lookup and secret scanners can recognise real keys (`apps/api/src/auth/api-keys/api-key-format.ts`). Changing `test` to `live` breaks the checksum |
| Storage | only `prefix` (`ck_test_{publicId}`), `last4`, and `HMAC-SHA256(pepper, full_key)`. The pepper lives outside the DB (env / KMS). |
| Why HMAC and not bcrypt | keys are 256-bit random, so brute force is infeasible and a fast keyed hash is sufficient. This keeps per-request verification fast (industry practice for high-entropy tokens). |
| Lookup | parse and check the checksum → fetch the row by prefix as `centrava_auth` (the only role that may read `secret_hash`, and only the verification columns; migration 0017) → constant-time compare of HMACs. An unknown prefix and a wrong secret get the same answer after the same work; whether a key is revoked or expired is said only after the secret matched. Permissions a key may not hold are ignored even if its row lists them |
| Scope | one org, one environment, a permission list (§2.3) |
| Lifecycle | the secret is in the creation response only, never in lists, revokes, logs or audit entries; optional expiry (status `expired` after it); revoke takes effect on the next request (keys are never cached) and is idempotent; `last_used_at` is written after verification without delaying the request, at most once a minute per key across all API processes |
| Creation | dashboard session only, never via API key (no key-mints-key escalation: `api_keys:*` cannot be granted to a key); the session must be from the last 10 minutes (`reauthentication_required`); the key works in the session's environment; it may hold only permissions an API key may have **and** that the creating member holds (a developer cannot make a key that moves outflows); `api_key.created` and `api_key.revoked` are audited in the same transaction (`apps/api/src/api-keys`) |
| Leak response | runbook: revoke → audit usage by `key_id` in logs → notify org. Post-launch: register the prefix with GitHub's secret scanning partner program. |

## 2. Authorization

### 2.1 Layers

1. **Route guard.** Every route contract declares its `access`: the one permission it needs, or
   why it is public; the field is required, so there is no default to forget. Routes without a
   contract (reference page, Better Auth) use `@Public(reason)`. The global `AccessGuard`
   (`apps/api/src/auth/access.guard.ts`) denies any handler that declares nothing, and the
   route-table meta-test fails CI on it. The guard resolves the caller once per request
   (`PrincipalResolver`) into `{ orgId, environment, permissions, actor }`:
   - **API key** (`Authorization: Bearer ck_…`, wins over a cookie): organization, environment
     (`ck_test_` → testnet, `ck_live_` → mainnet) and permissions come from the key. A
     `Centrava-Environment` or `Centrava-Organization` header, if sent, must match.
   - **Dashboard session** (cookie): the organization named by `Centrava-Organization`, which the
     dashboard takes from the page's URL; without the header, the session's active organization.
     The active organization is shared by every tab, so relying on it could make one tab act on
     another tab's organization. The header only selects: membership is checked against
     `members` on every request (removal and role changes apply immediately), and an organization
     the member is not in answers like an unknown one. Permissions come from the
     role (§2.3); `Centrava-Environment` is required. Requests that change data must carry the
     dashboard's `Origin` (CSRF protection; the dashboard's proxy must forward it). If the
     organization sets `require_2fa`, members without 2FA get `two_factor_required`.
   - **Mainnet** needs the platform switch (`FEATURE_MAINNET`) and the organization's
     `mainnet_enabled`; otherwise `environment_disabled`.
2. **Tenant scope.** `org_id` and `environment` come only from the authenticated principal
   (session + `Centrava-Organization` + `Centrava-Environment`, or API key). Never from request
   bodies or paths.
3. **Database RLS.** Transaction-local `app.org_id` / `app.environment`; policies `USING` +
   `WITH CHECK`; `FORCE ROW LEVEL SECURITY`. Shared tables the API role cannot read
   (`chain_events`) are reached only through narrow `SECURITY DEFINER` functions that check the
   tenant themselves (`movement_evidence`: only events behind the caller's own deposits and
   outflows). `indexer_status(network)` returns only a network-wide aggregate (counts, worst
   status, lowest cursor), never a stream, destination or address, so it reveals nothing about
   other tenants beyond what the network itself makes public. Changing a stream's status is not
   an API action: the operator command `pnpm db:resume-stream` runs as the indexer role and is
   audited (`indexer.stream_resumed`).
   An `expand[]` that shows another resource needs that resource's read permission too
   (`customers:read`, `ledger:read`), so expansion never widens what a key can see.
4. **Object rules.** E.g. you cannot remove the last owner; an operator cannot approve their own
   manual attribution (Beta). Member management (P5-T12, `apps/api/src/members`):
   - only owners grant, change or remove the owner role, or invite an owner (admins cannot make
     themselves owner);
   - the organization keeps at least one owner (`409 last_owner`), checked under a per-organization
     lock and enforced again by a database trigger for every path;
   - inviting checks the address is not a member yet (`member_exists`), allows one pending
     invitation per address (`invitation_pending`) and at most 50 open ones per organization
     (`invitation_limit_reached`, so the API cannot be used to send bulk email); invitations last 7
     days;
   - the invitee accepts through Better Auth signed in with the invited address (verified); our
     hook refuses the acceptance if the inviter may no longer grant that role (removed, demoted, or
     no longer an owner for an owner invitation);
   - requiring 2FA for the organization needs 2FA on your own account first
     (`two_factor_setup_required`), so nobody locks themselves out;
   - removing someone takes effect on their next request. API keys they created are organization
     credentials and keep working: review and revoke them when someone leaves.

### 2.2 Roles

| Role | Intended for |
|---|---|
| `owner` | founders / account owners: everything, including billing (later), ownership and mainnet enablement |
| `admin` | workspace administrators: members, keys, webhooks, destinations, settings |
| `developer` | integrators: keys, webhooks, event log, customers, deposit addresses; read operations data |
| `operator` | finance / ops: deposits, exceptions, reconciliation, balances; no keys or webhooks |
| `viewer` | read-only on operations data; no secrets, no developer config |

### 2.3 Permission matrix (MVP)

| Permission | owner | admin | developer | operator | viewer | API key (grantable) |
|---|:-:|:-:|:-:|:-:|:-:|:-:|
| `org:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `org:write` (name, settings) | ✓ | ✓ | | | | |
| `org:enable_mainnet` | ✓ | | | | | |
| `members:read` | ✓ | ✓ | ✓ | ✓ | ✓ | |
| `members:write` | ✓ | ✓¹ | | | | |
| `destinations:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `destinations:write` | ✓ | ✓ | ✓ | | | ✓ |
| `customers:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `customers:write` | ✓ | ✓ | ✓ | ✓ | | ✓ |
| `deposit_addresses:read/write` | ✓ | ✓ | ✓ | ✓ | read | ✓ |
| `deposits:read`, `outflows:read`, `balances:read`, `ledger:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `deposits:attribute` (Beta) | ✓ | ✓ | | ✓ | | |
| `outflows:write` (Beta) | ✓ | ✓ | | ✓ | | ✓ |
| `reconciliation:read` / `:run` | ✓ | ✓ | read | ✓ | read | ✓ |
| `exceptions:read` / `:write` | ✓ | ✓ | read | ✓ | read | read |
| `events:read` | ✓ | ✓ | ✓ | ✓ | | ✓ |
| `webhooks:read` / `:write` | ✓ | ✓ | ✓ | | | ✓ |
| `api_keys:read` / `:write` | ✓ | ✓ | ✓ | | | |
| `audit:read` | ✓ | ✓ | | | | |
| `indexer:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `indexer:replay` | platform operators only (MVP) | | | | | |

¹ Admins cannot grant or revoke `owner` or remove owners.

Default API key permission presets: **Full access** (all grantable), **Read only**, **Deposit
integration** (customers + deposit addresses + deposits + balances + events). Custom presets are
also available.

## 3. Secrets management

| Secret | Where it lives | Rotation |
|---|---|---|
| DB credentials (per role) | platform secret manager (cloud) / `.env` (local, git-ignored) | 90 days or on incident |
| `API_KEY_PEPPER_V1` (`_V2`) | secret manager | versioned: each key row stores the version that hashed it. To rotate, set `API_KEY_PEPPER_V2` on every API process; new keys then use V2 and V1 keys keep working. Remove V1 only after every active V1 key has been replaced and revoked |
| `WEBHOOK_SECRET_KEK` (key-encryption key) | KMS (cloud) / secret manager; the API and the worker need the same value | envelope encryption: re-wrap data keys on rotation (each blob records the KEK version it was made with; today only version 1 exists) |
| Better Auth secret | secret manager | on incident (invalidates sessions) |
| RPC provider API keys | secret manager | per provider policy |

**Webhook signing secrets** (P6-T01) cannot be hashed like API keys: the worker needs them to
sign. They are stored with envelope encryption (`createSecretBox` in `@centrava/core/webhooks`):

- Each secret gets a fresh random 32-byte data key and is encrypted with it (AES-256-GCM). The
  data key is encrypted ("wrapped") with the KEK, derived from `WEBHOOK_SECRET_KEK` with
  HKDF-SHA256. The database row holds the wrapped key and the ciphertext; the KEK never does, so a
  database dump alone reveals no secret.
- Both layers authenticate the organization, environment and endpoint ID as additional data: a
  ciphertext copied onto another endpoint's row does not decrypt.
- The API seals new secrets and returns each one once. Its database role (`centrava_app`) may
  write the ciphertext columns but not read them, so no route, bug or SQL injection in the API
  can read a secret back. Rotation moves the current secret to "previous" inside the database,
  through `rotate_webhook_endpoint_secret()` (SECURITY DEFINER, tenant-scoped, returns no secret).
- Only the worker (`centrava_system`) reads and opens the ciphertexts, to sign deliveries.

Rules: `.env.example` lists names with placeholder values only; `gitleaks` runs in pre-commit and
CI; services **fail to start** if a required secret is missing or is a known placeholder; secrets
never appear in logs, errors, analytics, URLs or client bundles. `NEXT_PUBLIC_*` variables are
reviewed in PRs.

## 4. Audit logging

Actions that MUST be audited (spec §16.3 + additions). **Status** is `recorded` when the API
writes the entry today (each with an integration test: `apps/api/test/integration/audit.test.ts`,
or the feature's own test such as `destinations.test.ts`), or the task that brings the feature and
its entry. The list is mirrored in
`packages/schemas/src/audit/audit-actions.ts`, and a test keeps the two identical.

| Action | When | Status |
|---|---|---|
| `auth.sign_in.failed` | repeated failed sign-ins for an account (above a threshold) | Beta |
| `auth.two_factor.enabled` | 2FA setup confirmed with the first code | recorded |
| `auth.two_factor.disabled` | 2FA turned off | recorded |
| `session.revoked` | a session ended by revoking it, or by a password change or reset (not by signing out or expiry) | recorded |
| `member.invited` | invitation sent | recorded |
| `member.invitation_canceled` | pending invitation cancelled | recorded |
| `member.joined` | invitation accepted (written after Better Auth commits, by the accept hook) | recorded |
| `member.removed` | member removed, or left | recorded |
| `member.role_changed` | member's role changed | recorded |
| `org.settings_changed` | organization name or two-factor requirement changed | recorded |
| `org.mainnet_enabled` | mainnet switched on for the organization | P12 |
| `api_key.created` | API key created | recorded |
| `api_key.revoked` | API key revoked (the first time) | recorded |
| `webhook_endpoint.created` | webhook endpoint created | recorded |
| `webhook_endpoint.updated` | webhook endpoint changed | recorded |
| `webhook_endpoint.deleted` | webhook endpoint deleted | recorded |
| `webhook_endpoint.secret_rotated` | signing secret rotated | recorded |
| `webhook_delivery.manual_retry` | delivery retried by hand (one, or an endpoint's failed deliveries in bulk) | recorded |
| `destination.created` | destination added | recorded |
| `destination.updated` | destination changed | recorded |
| `destination.archived` | destination archived | recorded |
| `destination.asset_allowed` | asset allowed on a destination | recorded |
| `destination.asset_disallowed` | asset removed from a destination | recorded |
| `deposit_address.disabled` | deposit address disabled (the first time) | recorded |
| `deposit.manually_attributed` | deposit attributed by hand | Beta |
| `outflow.classified` | outflow classified by hand | Beta |
| `ledger.adjustment_created` | ledger adjustment entry created | Beta |
| `reconciliation.run_started` | reconciliation run started by hand (dashboard or API key) | recorded |
| `exception.status_changed` | exception status changed | recorded |
| `indexer.replay_requested` | replay of a ledger range requested (by an operator, or automatically after a destination is registered) | recorded |
| `indexer.stream_resumed` | halted or paused stream resumed by a platform operator (`pnpm db:resume-stream`) | recorded |

How entries are written (P5-T07, `apps/api/src/audit`):

- `AuditService` is the only writer. API actions write inside the transaction that makes the
  change: a route marked `@Audited(...)` runs in one shared transaction, and if the entry cannot
  be written the change is rolled back. Entries that depend on what happened (a key is "revoked"
  only the first time) are written with `AuditService.record` in the handler's transaction.
- Better Auth's actions (2FA, sessions) are recorded by its database hooks, which run after its
  own transaction commits, once per changed row. They belong to an account rather than one
  organization, so each of the user's organizations gets an entry without an environment
  (visible in both). A user with no organization yet has no tenant to hold one. If such an entry
  cannot be written, the error is logged: the action has already happened.
- An `indexer.replay_requested` entry by the API comes from destination registration (P5-T08):
  after the destination commits, a catch-up replay is requested if events naming it were stored
  before it existed (migration 0019). The replay row and its entry commit together; the actor is
  the member or API key that registered the destination. Operator replays (`pnpm db:replay`)
  write their entry in the platform organization.

Each entry: actor (type, id, label), org, environment, action, target, request ID, IP, user agent,
timestamp, and metadata (field diffs; never secrets or full PII). Append-only (trigger + grants).
Visible to owner and admin through `GET /v1/audit-logs` (P5-T15; `audit:read`, which no API key
can hold); exportable later. The API shows entries as stored, so writers keep two rules: target
types come from `AUDIT_TARGET_TYPES` (`@centrava/schemas`, each with its public ID prefix or
none), and IDs in metadata are public IDs (`dst_…`, `usr_…`), never database UUIDs.

## 5. Application security controls

| Control | Implementation |
|---|---|
| Input validation | Zod at every boundary (HTTP, env config, RPC responses, webhook payload building); `strict()` objects |
| Output encoding | React escaping; no `dangerouslySetInnerHTML` except sanitized docs MDX |
| CSRF | `SameSite=Lax` cookie, and changes with it only from the dashboard's `Origin` (§2.1) |
| Dashboard proxy | `apps/web/lib/api-proxy.ts`: only `/api/v1/…`, no dot segments; an allow-list of request headers (never `Authorization` or internal headers); redirects are not followed; 30 s timeout. The web server holds no secrets. **Deployment:** put the dashboard behind an edge proxy that sets or appends `X-Forwarded-For` (Next keeps a value the client sent), and list only the web server in the API's `TRUST_PROXY`; otherwise clients could fake their address or all share one sign-in limit |
| Dashboard guard | `proxy.ts` only checks that a session cookie exists; the `[org]/[env]` layout asks the API for the session, membership and permissions. Unknown and foreign organizations both answer 404. `?next=` accepts same-origin paths only (no open redirect). Hidden navigation is a convenience: the API enforces every permission |
| CORS | API: no CORS for cookie routes (same-origin via proxy); API-key routes allow server-to-server (no browser usage promoted) |
| Security headers (web) | Content-Security-Policy with a nonce per request, `strict-dynamic`, `frame-ancestors 'none'` (`apps/web/proxy.ts`); HSTS, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, `nosniff` (`next.config.ts`). Every page renders per request because of the nonce. The documentation is built in advance, so its policy allows its own inline scripts. Every browser test fails when a page breaks the policy |
| DB safety | parameterised queries only (Drizzle); `statement_timeout` per role; least-privilege roles |
| Dependency hygiene | OSV-Scanner over the npm and Rust lockfiles, daily and on each change (`dependencies.yml`; accepted ones with reason and end date in `osv-scanner.toml`), CodeQL, OpenSSF Scorecard, Renovate configuration (the app is not installed yet), SBOM (CycloneDX) with each release (P10-T08) |
| CI/CD hardening | GitHub Actions pinned by commit SHA, least-privilege `GITHUB_TOKEN`, OIDC for cloud deploys (no long-lived cloud keys), protected branches, required reviews, signed tags |
| Logging | structured, with redaction; PII minimised (customers are referenced by `external_ref`) |
| Privacy | no end-user PII required; `metadata` documentation warns against storing PII; data export and deletion requests for dashboard users (GDPR-style) planned for Beta |

### 5.1 Deadlines for updates

Counted from the day a fix exists. Longer only with an entry in `osv-scanner.toml`: a reason, and the date
it ends.

| Severity | In something that runs | In build and test tools |
|---|---|---|
| Critical | 2 days | 7 days |
| High | 7 days | 30 days |
| Medium | 30 days | 90 days |
| Low, and ordinary updates | 90 days | 90 days |

A new version is installed at the earliest one day after it was published (`minimumReleaseAge`).

### 5.2 Cryptography in use

| Purpose | Algorithm | Key | Changing it |
|---|---|---|---|
| Passwords | scrypt N=2^15, r=8, p=3, 128-bit salt | none | settings stored per hash; new ones at the next password change |
| API keys | HMAC-SHA256 of a 256-bit random key | `API_KEY_PEPPER_V1` / `_V2`: API only | version stored per key (§3) |
| Webhook secrets at rest | AES-256-GCM, a data key per secret, HKDF-SHA256 | `WEBHOOK_SECRET_KEK`: API and worker only | version stored per secret |
| Webhook signatures | HMAC-SHA256 (Standard Webhooks) | one per endpoint, shared with the customer | rotation with an overlap |
| Sessions, signed cookies, 2FA secrets, links | random session tokens of 32 characters (about 190 bits); HMAC-SHA256; XChaCha20-Poly1305 | `BETTER_AUTH_SECRET`: API only | on an incident; signs everybody out and 2FA must be set up again |
| 2FA codes | TOTP, SHA-1, 6 digits (what authenticator apps support) | one per person | turn off and on |
| Randomness | Node's `crypto`, never `Math.random` for anything secret | | |

Keys are made by `pnpm env:init` locally and by the host's secret store later. Nobody shares one between
environments. A key that may have leaked is replaced the same day (runbook RB-06 for API keys).

### 5.3 Data and how it is protected

| Class | What | Rules |
|---|---|---|
| Secret | password hashes, sessions, 2FA secrets, API key hashes, webhook secrets, environment secrets | hashed or encrypted; readable by one database role; never in logs, URLs or answers (an API key and a webhook secret: once, when made) |
| Confidential | customers, addresses and balances per customer, members' names and emails, audit log, client addresses | one organization only (row-level security); `Cache-Control: no-store`; not sent to third parties; no analytics or trackers |
| Public | chain events, vault addresses, amounts on the network | already public on Stellar; the link to a customer is confidential |

Ledger, deposits, evidence, webhook events and audit entries are kept without end: they are the record.
Stored responses of `Idempotency-Key` are deleted after 24 hours. Deleting accounts comes with P11.

### 5.4 What is logged

JSON lines on standard output, times in UTC, one format in all services. They stay with the container
until P10-T05 copies them to a second place.

| Source | Content |
|---|---|
| API, each request | method, path (query values removed), status, duration, request ID, client address, organization, actor (`user` or `api_key` with its ID); refused requests too |
| API, security events (`"event": "auth.…"`) | sign-up, password sign-in, 2FA code, backup code, sign-out, password reset and change, 2FA on and off: outcome, client address, and the account as a keyed hash (many tries on one account show, the address does not) |
| Indexer, worker | streams, halts, deliveries, reconciliation, errors |
| Audit log (database) | who changed what (§4); for the organization, not for operators |

Never logged: bodies, passwords, tokens, keys, cookies. An error is written with its message, stack, codes and causes, but
without the values of a failed query, what PostgreSQL quotes from a row, or email addresses
(`packages/observability/src/safe-error.ts`).

### 5.5 Who talks to whom

| From | To | Why |
|---|---|---|
| browser | web | pages; the API through `/api/v1` |
| merchant's server | API | with an API key |
| web | API, documentation server | the visitor's cookie goes to the API only |
| API, indexer, worker | PostgreSQL | one role each |
| API, indexer, worker | the Stellar RPC in `STELLAR_RPC_URLS` | https in production |
| API | the mail server in `SMTP_URL`; `api.pwnedpasswords.com` | 5 characters of a hash (§1.1) |
| worker | addresses customers enter for webhooks | https, public addresses only (webhooks.md §6) |

## 6. Security process

- `SECURITY.md`: private vulnerability reporting through GitHub Security Advisories; response
  SLA targets (acknowledge within 72 h); safe-harbour language.
- Security review checklist in the PR template for changes touching auth, ledger, indexer
  decoding, webhooks or the contract.
- Pre-mainnet gate (Phase 12): external pentest, contract review, threat model refresh,
  incident-response drill, backup/restore drill.
