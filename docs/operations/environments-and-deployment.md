# Environments and Deployment

> **Status:** Proposed · Hosting provider is ⚑ decided at Phase 10 (spec-review D5).

## 1. Two meanings of "environment"

| Concept | Values | Meaning |
|---|---|---|
| **Product environment** (tenant data) | `testnet`, `mainnet` | which Stellar network a customer's data belongs to. Exists in *every* deployment. |
| **Deployment environment** (our infrastructure) | `local`, `preview`, `staging`, `production` | where the software runs |

Our `production` deployment serves both product environments. Mainnet stays feature-flagged
(`FEATURE_MAINNET=false`, plus per-org `mainnet_enabled`) until the mainnet gate.

## 2. Deployment environments

| Env | Purpose | Data | Network(s) | Deploys |
|---|---|---|---|---|
| local | development | seeds | local quickstart / testnet | `pnpm dev` |
| preview | per-PR web previews (optional) | ephemeral | — | on PR (web only) |
| staging | release candidate validation | synthetic | testnet | on merge to `main` |
| production | real users | real | testnet (+ mainnet after the gate) | on release tag, manual approval |

## 3. Runtime topology (production, initial)

```
          ┌──────────── CDN / edge ────────────┐
users ──▶ │ web (Next.js) ×2   docs (static)   │
          └───────────────┬────────────────────┘
                          │ /api/* proxy (same origin)
merchants ──────────────▶ api ×2 (stateless)
                          │
                 ┌────────┴────────┐
                 │  PostgreSQL     │  managed, PITR backups, encrypted at rest
                 └────────┬────────┘
     indexer-testnet ×2 (1 active via lease, 1 standby)
     worker ×2
```

- Each app is a separate container image built once per release and promoted from staging to
  production (no rebuild).
- Health checks: `/healthz` (liveness), `/readyz` (readiness) on every service.
- Migrations run as a **separate release step** (`migrate` job with the owner role) *before*
  rolling out new app versions. Migrations are backward-compatible with the previous app version
  (expand/contract).

### 3.1 What a host must offer, and AWS Amplify (looked at on 2026-12-25; the decision is P10-T04)

| Part | Needs |
|---|---|
| web, docs | a Node.js server for Next.js; `web` also needs `DOCS_URL` (ADR-0022) |
| api | a long-running Node.js container |
| indexer, worker | containers that **never sleep**: they read the chain every 2 seconds and send webhooks |
| PostgreSQL 18 | our own login roles (one with `BYPASSRLS`), session advisory locks, `LISTEN/NOTIFY` |

The new AWS Amplify (30 November 2026) could host `web` and `docs`, and its Basic plan costs nothing. It
cannot host the rest: server code runs per request for at most 60 seconds, no always-on process is
documented, its PostgreSQL is version 17 and refuses `CREATE ROLE`, which our tenant isolation is
built on, and on Basic it pauses after 100 compute hours a month or 7 days without use.
Sources: [pricing](https://aws.amazon.com/amplify/pricing/),
[quotas](https://docs.aws.amazon.com/amplify/latest/userguide/quotas-chapter.html),
[PostgreSQL differences](https://docs.aws.amazon.com/amplify/latest/userguide/backend-postgres.html).

The simplest shape that fits everything is one small virtual machine with Docker Compose (P10-T06).

**Free options for the whole application (looked at on 2026-12-25).** Free app platforms do not fit:
on [Render](https://render.com/docs/free) a free web service sleeps after 15 minutes without a
request, background workers are not free, and a free PostgreSQL is deleted after 30 days (plus 14 of
grace); a free [Neon](https://neon.com/docs/introduction/plans) database has 100 compute hours a
month, and our indexer asks every 2 seconds, so it would never rest. What fits is a free virtual machine:

| | Oracle Cloud Always Free ([limits](https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm)) |
|---|---|
| Size | Arm (Ampere A1), 1,500 OCPU hours and 9,000 GB hours a month: 2 OCPUs and 12 GB all month; 200 GB disk; 10 TB outbound |
| Runs | everything in the table above, with PostgreSQL 18 in a container |
| Risks | an idle machine may be reclaimed (over 7 days CPU p95, network **and** memory all under 20%); "out of host capacity" when creating it; no support promise. Backups must leave the machine |

**Recommendation for the testnet MVP:** one Oracle Always Free machine with Docker Compose. Public testnet
RPC, so no Stellar node of our own. The setup of §7 is what runs on it, and is tested on `arm64` every
night.

**Chosen for the first testnet version (2026-12-28):** one AWS EC2 machine in the founder's account, on the
[free plan](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html) with $100 of credit:
`t3.small` (2 processors, 2 GB, Intel), 30 GB of disk, an Elastic IP, two DuckDNS names, and a Gmail account of its own for
the emails ([how](../../apps/docs/content/docs/self-hosting.mdx)). The setup of §7 runs on it.

- **Cost:** about $21 a month at US list prices ($15 machine, $4 address, $2 disk; Mumbai not confirmed), so the credit lasts
  between four and five months. The 4 GB machine of the free plan (`c7i-flex.large`) would use it up in about six weeks.
- **Memory:** all containers together used about 900 MB in the install check, monitoring included. Building needs more, so the
  machine gets a swap file.
- **End:** after six months, or when the credit is used, AWS closes a free-plan account and we lose the data. Backups must leave the
  machine, and before that day it moves elsewhere or the plan is changed.

**Without a server:** the founder's own computer behind [Tailscale Funnel](https://tailscale.com/kb/1223/funnel) (`init
--tailscale`). Caddy then answers on 127.0.0.1 only and Tailscale holds the certificate. Online while the computer is on. Oracle
asks for a credit or debit card, which was not available.

Also looked at that day: Render, Neon and Vercel together. Render blocks the
[email ports](https://render.com/docs/free) and lets free services sleep, and 100 Neon compute hours are
[400 hours of the smallest size](https://neon.com/docs/introduction/plans), of about 730 in a month. Supabase documents
PostgreSQL 15 and 17, and Centrava uses `uuidv7()` of 18. A permanent Cloudflare Tunnel needs a domain.

**Next steps when needed:** an own domain and a mail provider before Centrava is shown widely (DuckDNS allows one
TXT record for a name; SPF, DKIM and DMARC need several), and any server with 2 processors and 4 GB when it must
always be online. On Oracle take 4 GB, not 12: a running Centrava uses about 1 GB, over the 20% below which an idle
machine may be reclaimed. A backup and `selfhost.env` move everything; the address changes.

## 4. CI/CD

```mermaid
flowchart LR
  PR[Pull request] --> CI[CI: lint, types, tests, security, build]
  CI -->|merge| main[main]
  main --> IMG[Build + sign images<br/>SBOM, cosign]
  IMG --> STG[Deploy staging<br/>migrate → roll out]
  STG --> SMOKE[Testnet smoke + e2e]
  SMOKE -->|tag vX.Y.Z + approval| PROD[Deploy production<br/>migrate → roll out]
```

- Cloud auth through GitHub OIDC (no long-lived cloud keys in GitHub).
- Rollback = redeploy the previous image. Migrations are never rolled back destructively; fixes
  roll forward.

## 5. Secrets and configuration

- 12-factor config through environment variables, validated at boot.
- Secrets from the platform secret manager, injected at runtime. Webhook-secret KEK in KMS.
- Separate DB credentials per role (`app`, `system`, `migrate`).

## 6. Backups and recovery

| Item | Target |
|---|---|
| Postgres point-in-time recovery | enabled, ≥ 7 days (≥ 30 days before mainnet) |
| RPO (max data loss) | ≤ 5 min (PITR); chain data can also be re-ingested within RPC retention |
| RTO (time to restore) | ≤ 4 h (MVP), measured in a restore drill |
| Restore drill | quarterly; before the mainnet gate; documented in runbooks |

Note: chain-derived data is *re-derivable* from the chain (within retention or via backfill).
Human actions (manual attributions, classifications, settings) are not, so they are the critical
backup content.

## 7. Self-hosting

One server with Docker Compose (P10-T06). The guide for whoever runs it is
[self-hosting](../../apps/docs/content/docs/self-hosting.mdx); this section is for whoever changes it.

| Part | What it is |
|---|---|
| [`docker-compose.selfhost.yml`](../../infra/compose/docker-compose.selfhost.yml) | all services, PostgreSQL, Caddy (TLS), a daily backup, and `migrate`, which runs before the services at every start |
| [`docker-compose.tunnel.yml`](../../infra/compose/docker-compose.tunnel.yml) | added when `TUNNEL` is set: Caddy on 127.0.0.1 only, behind Tailscale |
| [`scripts/selfhost.sh`](../../scripts/selfhost.sh) | `init` (settings and secrets), `up`, `share` (Tailscale: private, public, off), `status`, `backup`, `restore`, `down` |
| [`scripts/check-selfhost.sh`](../../scripts/check-selfhost.sh) | installs it, uses it, loses data and restores it. Every night on clean amd64 and arm64 machines |

- **Networks.** `edge` (Caddy, web, docs, api), `data` (PostgreSQL and its users, no route to the
  internet), `monitoring` (Prometheus and what it reads, no route either), `outside` (calls to the RPC,
  mail and webhooks). Only Caddy publishes ports; Grafana answers on 127.0.0.1 only.
- **Monitoring** (P10-T05) is the profile `monitoring`, on by default: Prometheus, Alertmanager and
  Grafana with the files in [`infra/monitoring`](../../infra/monitoring); see
  [observability §3](observability-and-runbooks.md#3-alerts). The backup container writes the age of the
  last backup and the free disk space to a file, which Caddy shows to Prometheus on an unpublished port.
- **Client addresses.** Caddy trusts no proxy, so it replaces `X-Forwarded-For`; `web` passes it on, and
  the API trusts private addresses only, which are Caddy and `web`.
- **Unencrypted inside.** Traffic between the containers stays on this one machine (ASVS 12.3, accepted
  in the [security review](../security/asvs-l2-review.md)). Do not spread the services over several machines
  without adding TLS.
- **Backups** are taken as superuser, because row-level security hides the tenants' rows from the owner.
  The check compares all tables, owners, rights and rules before and after a restore.
- **Assets.** `migrate` also adds the network's well-known assets (`pnpm db:assets`,
  `packages/db/src/asset-catalogue.ts`). Before, only the sample data did, which production refuses: a new
  installation would have had no asset to accept.
