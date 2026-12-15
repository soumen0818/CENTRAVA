# Local Development (planned)

> **Status:** Planned. This describes the target developer experience that Phase 1 must deliver.
> Commands are updated to match reality when implemented.

## 1. Prerequisites

| Tool | Version | Install |
|---|---|---|
| Node.js | 26 LTS (`.nvmrc`) | `fnm` / `nvm` / `mise` |
| pnpm | 12.29.0 (`packageManager` field) | `npm install -g pnpm@12.29.0` (Node 26 no longer bundles Corepack, and Corepack 0.34 cannot run pnpm 12's native binary; P0) |
| Docker + Compose | current | Docker Desktop / Engine |
| Rust + stellar-cli | only for contract work | `rustup` + `rustup target add wasm32v1-none`; stellar-cli ≥ 30.0.1 from the [GitHub release](https://github.com/stellar/stellar-cli/releases) (verify the SHA-256 digest) or `cargo install --locked stellar-cli` |

## 2. First run (target: < 10 minutes)

```bash
git clone https://github.com/<org>/centrava && cd centrava
pnpm install
cp .env.example .env              # safe local defaults; no real secrets needed
pnpm dev:infra                    # docker compose: postgres:18 + stellar quickstart (local network)
pnpm db:migrate && pnpm db:seed   # schema + clearly labelled sample data
pnpm dev                          # turbo: api :4000, web :3000, docs :3001, indexer, worker
```

Then open `http://localhost:3000`, sign in with the seeded demo user (printed by `db:seed`), and
follow the in-app Quick start against the **local** network.

## 3. Networks in development

| Mode | `STELLAR_NETWORK` | Use |
|---|---|---|
| local (default) | `local` | quickstart container; instant funding; deterministic; resets on restart |
| testnet | `testnet` | real testnet via SDF public RPC; for manual end-to-end checks |

Helper scripts: `pnpm stellar:fund <G…>` (friendbot or local funding), `pnpm stellar:deploy-vault`,
`pnpm stellar:send --to W… --asset USDC --amount 10`.

## 4. Common tasks

| Task | Command |
|---|---|
| Run all checks | `pnpm check` (typecheck + lint + unit) |
| Unit tests (watch) | `pnpm test --filter @centrava/ledger -- --watch` |
| DB integration tests | `pnpm test:integration` (needs Docker) |
| E2E (browser) | `pnpm test:e2e` |
| New migration | edit `packages/db/src/schema/*` → `pnpm db:generate` → review SQL → `pnpm db:migrate` |
| Regenerate OpenAPI + clients | `pnpm openapi:generate` |
| Contract build and test | `pnpm contracts:test` (wraps `cargo test` in `contracts/`) |
| Reset local state | `pnpm dev:reset` (drops DB volume + restarts quickstart) |

## 5. Environment variables (names only; see `.env.example`)

```
DATABASE_URL_APP, DATABASE_URL_SYSTEM, DATABASE_URL_MIGRATE
BETTER_AUTH_SECRET, BETTER_AUTH_URL
API_KEY_PEPPER_V1, WEBHOOK_SECRET_KEK
STELLAR_NETWORK, STELLAR_RPC_URLS, STELLAR_NETWORK_PASSPHRASE
APP_URL, API_URL, DOCS_URL
ALLOW_HTTP_WEBHOOKS (dev only), LOG_LEVEL, OTEL_EXPORTER_OTLP_ENDPOINT (optional), SENTRY_DSN (optional)
FEATURE_MAINNET (false)
```

All variables are validated at startup by a Zod schema in `packages/core/env`. The process exits
with a clear message if any is missing or invalid.

## 6. Troubleshooting (to be filled as issues appear)

- Port in use → `pnpm dev:ports` lists the ports in use.
- Quickstart not ready → `pnpm dev:infra:logs stellar`; the RPC health check must pass before the
  indexer starts.
