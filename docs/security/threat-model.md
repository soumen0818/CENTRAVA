# Threat Model

> **Status:** v0.2, checked against the code on 2026-12-26 ([review](asvs-l2-review.md)) · **Method:** STRIDE per component + abuse cases · **Review:**
> before Beta, before the mainnet gate, and after any architecture change.
> Security is a product requirement, not a final sprint task (spec §16).

## 1. Assets we protect

| Asset | Why it matters |
|---|---|
| Ledger integrity (balances, journal) | Businesses credit their users based on it. Corruption means real financial loss for them. |
| Attribution correctness | Mis-attribution moves value to the wrong customer. |
| Tenant data isolation | Customer lists and volumes are commercially sensitive. |
| API keys and webhook secrets | Allow impersonation of the business or forged notifications. |
| Webhook delivery integrity | Forged webhooks could trigger merchant credits. |
| Availability of ingestion | Delays cause support load; gaps beyond retention risk missed deposits. |
| Audit trail | Needed for investigations and trust. |

**Not in scope by design:** private keys controlling funds. Centrava holds none (ADR-0003). This
removes the highest-impact threat class. Keep it that way. The test deposit button signs with a key made for one
payment of free test XLM and then forgotten; it is refused on mainnet (ADR-0021).

## 2. Actors

External attacker · malicious tenant (signed-up user attacking other tenants) · compromised
merchant endpoint · malicious token or contract author on Stellar · compromised or faulty RPC
provider · insider with database access · compromised dependency (supply chain) · curious
self-hoster misconfiguring the deployment.

## 3. Data flow (security view)

```mermaid
flowchart LR
  subgraph internet[Untrusted]
    B[Browser]; M[Merchant server]; X[Attacker]; T[Token contracts]; R[RPC provider]
  end
  subgraph platform[Centrava trust zone]
    WEB[web]; API[api]; IDX[indexer]; WRK[worker]; DB[(Postgres)]
  end
  B -->|TLS, session cookie, CSRF| WEB --> API
  M -->|TLS, API key| API
  API --> DB
  IDX -->|JSON-RPC| R
  T -.events via chain.-> R
  IDX --> DB
  WRK --> DB
  WRK -->|HTTPS, SSRF guard, signed| M
```

## 4. STRIDE analysis

| # | Threat | Component | Mitigation | Status |
|---|---|---|---|---|
| S1 | Credential stuffing or phishing of dashboard users | auth | Better Auth rate limits per client address (sign-in 3 per 10 s), 12-character minimum, required email verification, TOTP 2FA with encrypted backup codes and lockout, session revocation, 30-day absolute session cap (P5-T02, V59). Our own per-address limits on failed authentication (P5-T06). Per-account sign-in limits rejected (they let anyone lock a victim out). Still open: org-enforced 2FA (P5-T03), limits shared across replicas (when the API runs more than one), login notifications (Beta). Breached and predictable passwords refused at sign-up, change and reset; each 2FA code works once and 2FA cannot be skipped with a "trusted device" (P10-T03); every try is logged with the client address | done, except login notifications and shared limits |
| S2 | Stolen API key used from attacker infrastructure | api | prefixed keys with a checksum (ready for GitHub secret scanning, post-launch), last-used display, revocation on the next request, scoped permissions no wider than the creator's, keys never shown again after creation, audit entries, expiry (P5-T04); optional IP allow-list (Beta) | done P5-T04 (IP allow-list: Beta) |
| S3 | **Forged deposit via fake token events** (malicious contract emits `transfer` to our vault with a victim's routing ID) | indexer | only allow-listed contract IDs count; classic-asset contract IDs are derived deterministically from code + issuer + passphrase; reconciliation R1 backstop | **critical**, done P3/P4 |
| S4 | Forged webhooks to merchants | merchant side | Standard Webhooks HMAC signatures, timestamp tolerance, SDK verification helper, docs warn to verify raw body | done P6 |
| S5 | RPC provider returns fabricated or stale events | indexer | each RPC, fallbacks included, proves its network passphrase before its first answer is used; sanity checks (ledger monotonicity, close-time plausibility); reconciliation against `balance()`; https only in production (P10-T03); mainnet: cross-check a second provider for balance reads (Phase 12) | done P4, second provider P12 |
| S6 | Cross-site request forgery: a malicious page makes a signed-in member's browser change data | api | `SameSite=Lax` cookie; the API accepts data-changing requests with the session cookie only from the dashboard's `Origin` (`origin_not_allowed`); API keys are not browser credentials (P5-T03) | done P5-T03 |
| S7 | A route shipped without any access check | api | contracts must declare `access` (no default); global deny-by-default guard; route-table meta-test fails CI on any undeclared handler (P5-T03) | done P5-T03 |
| S8 | Registering an address one does not control: another business's vault (to watch its deposits, or to block its owner), a token contract, or a contract on another network | api | the RPC must hold a contract at the address on this environment's network, and token contracts (SACs) are refused; each RPC proves its network passphrase first; one organization per address (global unique key, the refusal never names the other organization), so deposits are never shown to two tenants; registering moves no money (non-custodial). Squatting an address blocks its real owner: support case today, proof of control by signed challenge in Beta | P5-T08 / Beta |
| T1 | Tampering with ledger rows (bug or insider) | db | immutable triggers, revoked UPDATE/DELETE grants, balanced-entry constraint, reconciliation R2, audit log; later: hash-chained journal entries for tamper evidence | done P2 |
| T2 | Mass assignment or parameter tampering (changing `org_id`, `customer` across tenants) | api | Zod strict schemas (unknown keys rejected); org and env from auth context only, never from the body; RLS `WITH CHECK` | done P5 |
| T3 | Replay or double-processing causing double credit | indexer | DB unique constraints (three levels), idempotent processing, property tests | done P4 |
| T4 | A client retry (network timeout) repeats a write, or a key is reused to fetch another request's stored response | api | `Idempotency-Key`: the key row, the request's changes and the stored response commit in one transaction; per-key advisory lock refuses a concurrent duplicate; fingerprint of method, path, query and body refuses reuse with another request (422); keys scoped to organization + environment; access checked again before a replay; responses holding secrets are never stored (the route refuses the header) | done P5-T05 |
| R1 | Operator denies a manual attribution or key revocation | api | append-only audit log with actor, IP, request ID; exception trails | done P5 |
| I1 | **Cross-tenant data leak** (IDOR) | api / db | service-layer scoping + RLS with `FORCE`; 404 for foreign IDs; automated cross-tenant test suite over every endpoint (P5-T13: generated from the route table, other tenant, other tenant's key, other environment) | **critical**, done P5 |
| I2 | Secrets in logs or error reports | all | Pino redaction paths (`authorization`, `*secret*`, `cookie`, `set-cookie`); request bodies are never logged; query values, the password-reset token path and redirect `Location` values are redacted in request logs (P5-T02); errors are logged without the values of a failed query, row contents and email addresses (`safe-error.ts`); Sentry/OTel scrubbing when they are added | done P1 / P5 |
| I3 | Webhook secret disclosure from DB dump | db | AES-256-GCM envelope encryption with KEK outside DB (KMS / env) | done P6 |
| I4 | Enumeration of customers via routing IDs | api / chain | random 63-bit routing IDs; addresses only returned to authorised callers. On-chain events are public by nature; we document that business volume is publicly observable on Stellar. | done P3 |
| D1 | API flooding / expensive queries | api | token-bucket rate limits per key, member and address, and per address for failed authentication before any credential lookup (P5-T06); pagination caps (max 100); query timeouts (`statement_timeout`), indexes; measured with 100,000 deposits every night (P10-T02) | done |
| D2 | Webhook endpoint that tarpits (slow responses) | worker | 10 s timeout, per-endpoint concurrency cap, auto-disable | done P6 |
| D3 | Event flood to a vault (dust attack: thousands of tiny transfers) | indexer | processing is O(1) per event; batching; per-destination **deduplication and aggregation** of exceptions: 20 separate ones per destination and type, then one collective exception that links every deposit (P8-T04); optional minimum-amount threshold for creating exceptions (still ledgered) in Beta | aggregation done P8-T04 / Beta |
| D4 | RPC outage beyond retention → missed events | indexer | retention-headroom alerting, halt on gap, backfill path, second RPC provider | done P4; second provider Beta |
| D6 | One free account uses up the server or the public RPC: many organizations, vaults, invitations | api | 5 organizations per owner, 25 vaults per environment, 50 invitations per organization and day; per-address limits group IPv6 by /64 | done (review of 2026-12-28) |
| D7 | Our emails used to flood a stranger's mailbox | api | 5 per kind and address, then one per 12 minutes; at most 200 waiting | done (review of 2026-12-28) |
| D5 | Test deposits used to exhaust friendbot, or to keep requests open | api | one at a time per organization, five per process, 25 s limit, no database transaction held; needs `deposit_addresses:write`; testnet only | P9-T04 |
| E1 | Privilege escalation via role changes | api | only owners grant, change or remove the owner role; cannot demote last owner; re-auth for role changes; audit | done P5 |
| E2 | **SSRF** through webhook URLs into cloud metadata / internal services | worker | safe-fetch (DNS resolve + IP pinning + range blocklist + no redirects), dedicated tests: built in P6-T03 (`@centrava/core/webhooks` rules, `apps/worker/src/webhooks/http/safe-fetch.ts`, bypass suite against a live server) | **critical**, done P6 |
| E3 | Supply-chain compromise (malicious npm or crate update) | build | lockfile + `pnpm` `minimumReleaseAge`, install scripts denied, daily OSV scan (P10-T03; until then none ran), CodeQL, GitHub Actions pinned by SHA; SBOM and provenance with releases (P10-T08) | done, except releases |
| E4 | Self-hosted deployment exposes admin surfaces | ops | secure defaults: no default passwords, required secrets at boot (fail fast), internal metrics port not public, docs hardening guide | done P1; self-hosted setup and guide, with only the TLS proxy reachable, P10-T06 |
| S9 | Clickjacking or script injection in the dashboard | web | Content-Security-Policy with a nonce per request, no framing by other sites, React escaping, no HTML from users (P10-T03) | done P10-T03 |

## 5. Vault contract threats (template)

| Threat | Mitigation |
|---|---|
| Unauthorized withdrawal | `require_auth` + role check on operator; tests for every unauthorized path |
| Admin key compromise | recommend multisig admin; two-step admin transfer; pauser role separate |
| Malicious upgrade | admin-only upgrade; recommend timelock + multisig; publish Wasm hashes |
| Withdrawal of an unexpected token | token allow-list |
| Muxed address in storage key | host rejects it (CAP-84); covered by test |
| State archival making the vault unusable | the vault extends it on every use; archived data is restored automatically (CAP-66); extension guidance. No monitoring yet |

## 6. Abuse cases specific to deposits

1. **Wrong-customer credit through memo typo.** Mitigated by random sparse routing IDs, so a typo
   becomes unmatched (spec-review B3).
2. **Customer claims "I deposited but was not credited".** Evidence trail: search by tx hash
   shows exactly what Centrava saw and why.
3. **Attacker sends to a disabled address hoping to be credited.** Disabled addresses go to
   suspense and an exception.
4. **Same on-chain event watched by two orgs.** Global unique constraint on destination address
   per network.
5. **Operator attributes suspense funds to a colluding customer.** Reason required, audit log,
   approval above threshold (Beta), and periodic review report of manual attributions.

## 7. Residual risks (accepted for MVP, documented)

- Single RPC provider on testnet (SDF public endpoint). Acceptable for testnet.
- No independent penetration test or contract audit yet. Must be completed before the mainnet
  gate.
- On-chain privacy: deposit amounts and destinations are public on Stellar by design.
- Session tokens are stored as Better Auth issues them (not hashed). Only the `centrava_auth`
  database role can read the `sessions` table, and a session lasts at most 30 days; a database
  dump would still expose live sessions, so backups must be treated as secret.
