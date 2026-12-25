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
RPC, so no Stellar node of our own. Our images must be built for `arm64`. Not decided until P10-T04.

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

`infra/compose/docker-compose.selfhost.yml` + `docs/self-hosting` guide (Phase 10):
- single host, Postgres, all services, Caddy for TLS;
- required secrets generated by `scripts/selfhost-init.sh`;
- hardening checklist (firewall, backups, updates, metrics port private).
