# Local Development

> **Status:** Implemented in Phase 1 (P1-T10). Commands below exist and were checked on a fresh
> setup, last in a clean Ubuntu 24.04 on 2026-12-25
> ([fresh-developer test](../research/fresh-developer-test.md)).

## 1. Prerequisites

| Tool | Version | Install |
|---|---|---|
| Node.js | 26.15.0 (`.nvmrc`) | `fnm install` / `nvm install` / `mise install` (each reads `.nvmrc`) |
| pnpm | 12.29.0 (`packageManager` field) | `npm install -g pnpm@12.29.0` (Node 26 no longer bundles Corepack, and Corepack 0.34 cannot run pnpm 12's native binary; P0) |
| Docker + Compose | Docker Engine 25+ with Compose v2 | Docker Desktop / Docker Engine |
| gitleaks | 8.30+ (optional, recommended) | [release binary](https://github.com/gitleaks/gitleaks/releases): verify the SHA-256 from `checksums.txt`. Without it the pre-commit secret scan is skipped (CI still runs it). |
| Rust, a C compiler + stellar-cli | for contract work and for deploying a vault, so also for a first deposit | C compiler: `sudo apt install build-essential` (Ubuntu, Debian) or `xcode-select --install` (macOS). `rustup` + `rustup target add wasm32v1-none`; stellar-cli ≥ 30.0.1 from the [GitHub release](https://github.com/stellar/stellar-cli/releases) (verify the SHA-256 digest) or `cargo install --locked stellar-cli` |

## 2. First run (about 3 minutes, mostly downloads)

```bash
git clone https://github.com/soumen0818/CENTRAVA.git centrava && cd centrava
pnpm install          # dependencies + git hooks (lefthook)
pnpm env:init         # creates .env from .env.example with random local secrets (mode 600)
pnpm dev:infra        # PostgreSQL 18 + private Stellar network; waits until both are healthy
pnpm db:migrate       # creates the database schema; safe to run again, applies only new migrations
pnpm db:seed          # the assets, and a demo organization with sample data; safe to run again
pnpm dev              # every app in watch mode (Turborepo)
```

Check that everything answers:

```bash
curl localhost:4000/healthz     # {"status":"ok"}  api
curl localhost:4100/healthz     # indexer
curl localhost:4200/healthz     # worker
open http://localhost:3000      # website; sign in for the dashboard
open http://localhost:3000/docs # documentation
```

The seed is needed even if you do not use the demo organization, because it adds the assets. The demo
organization has a sample vault, three sample customers and their deposit addresses, all labelled
"sample data"; the seed is refused when `NODE_ENV=production`. It adds no deposits: those need real
payments on the network.

Then open http://localhost:3000/sign-up and follow the setup guide to a first credited deposit; the
[quick start](../../apps/docs/content/docs/quick-start.mdx) has every step. With `SMTP_URL` empty, the
API prints its emails in the terminal: open the verification link from there.

## 3. Services and ports

| Service | Port | Endpoints | Notes |
|---|---|---|---|
| api | 4000 | `/v1/…`, `/healthz`, `/readyz` | public API; probes stay outside `/v1` |
| api metrics | 9464 | `/metrics` | Prometheus; internal only, never on the public port |
| indexer | 4100 | `/healthz`, `/readyz`, `/metrics` | internal |
| worker | 4200 | `/healthz`, `/readyz`, `/metrics` | internal |
| web (website and dashboard) | 3000 | `/`, `/dashboard`, `/healthz` | Next.js |
| docs | 3001 | `/docs`, `/healthz` | Next.js; read it at http://localhost:3000/docs |
| PostgreSQL 18 | 5432 | | `POSTGRES_HOST_PORT` changes the host port |
| Stellar RPC | 8000 | `/rpc`, `/friendbot` | private network, Protocol 30 |

All Docker ports bind to `127.0.0.1`, so nothing is reachable from other machines.

## 4. Environment variables

`pnpm env:init` copies [`.env.example`](../../.env.example) to `.env` and replaces every
`replace-with-…` placeholder with a random value. `.env` is git-ignored; never commit it. To start
over: `pnpm env:init --force` (then `pnpm dev:reset`, because the database roles were created with
the old passwords).

Every service validates its variables at startup with a Zod schema (`@centrava/core/env`) and
refuses to start, listing every problem, if a value is missing, malformed or still a placeholder:

```
api: invalid environment configuration (3 problems):
  - BETTER_AUTH_SECRET: must be at least 32 characters
  - BETTER_AUTH_SECRET: is still a placeholder; run `pnpm env:init` or set a real value
  - STELLAR_NETWORK_PASSPHRASE: does not match the official passphrase for STELLAR_NETWORK=local
See .env.example for every variable and run `pnpm env:init` to create a local .env.
```

Names (values and comments in `.env.example`):

```
NODE_ENV, LOG_LEVEL
API_PORT, API_METRICS_PORT, INDEXER_PORT, WORKER_PORT
APP_URL, API_URL, DOCS_URL
POSTGRES_PASSWORD, POSTGRES_HOST_PORT
DATABASE_URL_MIGRATE, DATABASE_URL_APP, DATABASE_URL_SYSTEM, DATABASE_URL_AUTH
BETTER_AUTH_SECRET, BETTER_AUTH_URL, API_KEY_PEPPER_V1, API_KEY_PEPPER_V2 (optional), PASSWORD_BREACH_CHECK (`hibp` or `off`), WEBHOOK_SECRET_KEK
STELLAR_NETWORK, STELLAR_RPC_URLS, STELLAR_NETWORK_PASSPHRASE, FEATURE_MAINNET
TRUST_PROXY, RATE_LIMIT_BURST, RATE_LIMIT_PER_SECOND, RATE_LIMIT_IP_BURST, RATE_LIMIT_IP_PER_SECOND (defaults are fine)
ALLOW_HTTP_WEBHOOKS, OTEL_EXPORTER_OTLP_ENDPOINT (optional), SENTRY_DSN (optional)
EMAIL_FROM, SMTP_URL (optional in development, required in production)
```

**Database roles.** On its first start the Postgres container creates four login roles from the
`DATABASE_URL_*` values: `centrava_owner` (migrations), `centrava_app` (API, row-level security),
`centrava_system` (indexer and worker, `BYPASSRLS`) and `centrava_auth` (Better Auth inside the
API, identity tables only), plus the `centrava_readonly` group role.
See [infra/README.md](../../infra/README.md). If your database volume was created before P2-T02
(no `centrava_readonly` role), `pnpm db:migrate` fails: run `pnpm dev:reset` once (it deletes
the local database and starts it again), then `pnpm db:migrate`.

If your `.env` or database is from before P5-T02 (no `DATABASE_URL_AUTH`, no `centrava_auth`
role), `pnpm db:migrate` fails with `role "centrava_auth" does not exist`. Either start over
(`pnpm env:init --force`, then `pnpm dev:reset` and `pnpm db:migrate`), or keep your data: add a
`DATABASE_URL_AUTH` line like the one in `.env.example` with a password of your choice, create the
role with that password (`docker compose --env-file .env -f infra/compose/docker-compose.yml exec postgres psql
-U postgres -d centrava -c "CREATE ROLE centrava_auth LOGIN NOINHERIT BYPASSRLS PASSWORD '…'; GRANT
CONNECT ON DATABASE centrava TO centrava_auth"`), then run `pnpm db:migrate`.

**Email in development.** Without `SMTP_URL`, the API does not send email: it writes each message
(verification, password-reset and invitation links included) in the terminal as plain text between two
lines, so you can open the link from there. Set `SMTP_URL` (for example a local Mailpit at `smtp://localhost:1025`) to send for real.

## 5. Networks in development

| Mode | `STELLAR_NETWORK` | RPC | Use |
|---|---|---|---|
| local (default) | `local` | `http://localhost:8000/rpc` | Docker quickstart; instant friendbot funding; **resets on every restart** |
| testnet | `testnet` | `https://soroban-testnet.stellar.org` | real testnet via SDF public RPC, for manual end-to-end checks |

`pnpm demo` starts everything on the testnet with one command, with a database of its own ([README](../../README.md#how-to-run));
`pnpm env:init --testnet` writes only the settings. In an existing `.env`, set:
`STELLAR_NETWORK=testnet`, `STELLAR_RPC_URLS=https://soroban-testnet.stellar.org` and
`STELLAR_NETWORK_PASSPHRASE=Test SDF Network ; September 2015`. Mainnet is refused unless
`FEATURE_MAINNET=true`, which stays off until the mainnet readiness gate (P12).

A fresh local network has **no token contracts**, not even the one for XLM (verification log
V41). Payments in XLM or a test asset need that asset's SAC deployed first. The ID is always the
derived one (`deriveSacContractId`), so deploying again after a restart gives the same address:

```sh
stellar keys generate centrava-local-dev --network local --fund   # once; a local-only test key
stellar contract asset deploy --asset native --source-account centrava-local-dev --network local
# → CDMLFMKMMD7MWZP3FKUBZPVHTUEDLSX4BYGYKH4GCESXYHS3IHQ4EIG4
```

The key's account exists only on your local network and holds play money; never fund it on testnet or
mainnet. After each restart, run the second command again (the key needs funding again too:
`stellar keys fund centrava-local-dev --network local`).

Deploy a vault on the local network with checks before and after (published Wasm hash, network,
derived SAC IDs, code hash and admin read back from the ledger):

```sh
pnpm contracts:build
pnpm stellar:deploy-vault --network local --source centrava-local-dev --allow-asset native \
  --operator <G…> --pauser <G…>
```

## 6. Common tasks

| Task | Command |
|---|---|
| Run every check (as CI does) | `pnpm build && pnpm check` |
| Lint only (Biome + boundaries + unused code) | `pnpm lint` (run `pnpm build` first: boundary rules read each package's `dist/` types) |
| Format and fix | `pnpm format` |
| Type-check | `pnpm typecheck` |
| Unit tests (all) | `pnpm test` |
| Unit tests (one package, watch) | `pnpm --filter @centrava/core exec vitest` |
| Infrastructure logs | `pnpm dev:infra:logs` (append `postgres` or `stellar`) |
| Stop infrastructure (keep data) | `pnpm dev:infra:down` |
| Reset local state | `pnpm dev:reset` (deletes the database volume; the Stellar network always restarts fresh) |
| Build a Docker image | see [infra/README.md](../../infra/README.md#images) |
| Pack the publishable `@centrava/stellar` | `pnpm stellar:pack` (tsdown build, `pnpm pack`, then checks the tarball by installing it into an empty project; publishes nothing) |
| Check the `@centrava/sdk` package | `pnpm sdk:pack` (packs it, installs it into an empty project, runs and type-checks it; publishes nothing) |
| Run the example shop | `pnpm example:merchant` on http://127.0.0.1:3200, after the setup in [its README](../../examples/merchant-node/README.md) |
| Check the documentation site's links | `pnpm build && pnpm docs:links`: every link and `#section` of the built site must exist |
| Chain integration test | `pnpm test:chain` (needs `pnpm dev:infra`, stellar-cli and the Rust toolchain: builds the vault, deploys it on the local network, pays W addresses, fetches and decodes the events; then the indexer end-to-end test: a throwaway Postgres in Docker, the built indexer as a real process, W payments credited and a withdrawal recorded; about 1 minute) |
| Integration tests (database, API auth flow) | `pnpm test:integration` (starts its own throw-away Postgres in Docker; does not touch your dev database) |
| Migration check (as CI) | `scripts/check-migrations.sh [BASE_REF]`: fresh database, schema drift, and upgrade from `BASE_REF` with seed data. Uses its own container on port 55432 |
| Reliability suite | `pnpm test:reliability scenarios` (about 1.5 minutes; starts its own Postgres in Docker) and `pnpm test:reliability backlog` (100,000 events, 20 minutes or more; `BACKLOG_EVENTS=10000` for a quick look). Both run every night in CI |
| Performance suite | `pnpm test:performance` (about 3 minutes; starts its own Postgres in Docker; close other heavy programs first). `SHOW=40` lists more API reads. Runs every night in CI |
| E2E (browser) | `pnpm test:e2e` (needs `pnpm dev:infra`, stellar-cli and the Rust toolchain; the first time also `pnpm --filter @centrava/web exec playwright install --only-shell chromium`). Starts its own database, API, indexer, worker and dashboard on ports 3100, 3101, 4300, 4310, 4320 and 9564, so it can run next to `pnpm dev`. Screenshots of failures: `apps/web/.playwright/` |
| Demo video | `pnpm demo:record` (as E2E, and ffmpeg and gitleaks). Records the MVP's 13 promises on the same stack into `demo-output/` ([MVP acceptance](../product/mvp-acceptance.md) §5) |
| Product film | `pnpm demo:film` (as E2E, and ffmpeg; about 20 minutes). Plays the whole story in a real browser, draws the film from it, and takes the README's pictures, all into `demo-output/`. The narrator's words are in [narration.ts](../../apps/web/e2e/demo/narration.ts); a recording of each line, `line-01.wav` and so on, goes into `demo-output/film/voice/` (ours were made with the open-source voice Kokoro). Without recordings the film is silent |
| Apply migrations | `pnpm db:migrate` |
| Resume a halted or paused stream (operator) | `pnpm db:resume-stream --network local --group 0 --requested-by <user uuid> --actor <name> --reason <why> [--epoch <n>]`: sets a `halted_gap`, `halted_error` or `paused` stream back to `running` from its cursor (audited; refuses `halted_reset`). Uses `DATABASE_URL_SYSTEM` |
| Replay a ledger range (operator) | `pnpm db:replay --network local --from <ledger> --to <ledger> --requested-by <user uuid> --actor <name> --reason <why> [--destination <uuid>]`: asks the running indexer to process stored events again (audited; nothing is posted twice, changed results open a `replay_divergence` exception). Uses `DATABASE_URL_SYSTEM` |
| New migration | edit `packages/db/src/schema/*` → `pnpm db:generate` → review SQL → `pnpm db:migrate`. For SQL Drizzle cannot express (functions, RLS policies, triggers, grants): `pnpm db:new-migration --name=<what-it-does>` |
| Regenerate the API contract | `pnpm api:contract`: writes `packages/schemas/openapi.json` and `docs/api/errors.md` (and the same page for the documentation site) from the route contracts and the error catalogue. It also regenerates the typed client in `packages/sdk/src/generated/` from that document. Run it after changing a contract and commit all of them; CI fails when any is out of date. |
| API reference | http://localhost:4000/v1/reference (Scalar) and http://localhost:4000/v1/openapi.json while `pnpm dev` runs |
| Contract lint, build, test | `pnpm contracts:lint`, `pnpm contracts:build`, `pnpm contracts:test` (needs `~/.cargo/bin` and stellar-cli on `PATH`; see [contracts/centrava-vault](../../contracts/centrava-vault/README.md)) |

## 7. Git hooks

Installed by `pnpm install` ([`lefthook.yml`](../../lefthook.yml)):

| Hook | What runs |
|---|---|
| pre-commit | Biome check and auto-fix on staged files; gitleaks on staged changes (if installed) |
| commit-msg | commitlint: Conventional Commits and a `Signed-off-by:` line (`git commit -s`) |

CI runs the same checks, so skipping hooks (`LEFTHOOK=0`) only delays the failure.

## 8. Troubleshooting

| Problem | Fix |
|---|---|
| Indexer logs `stream halted` with `halted_reset` after the local Stellar container was recreated | Expected: the local chain started again from ledger 1, and the indexer refuses to mix the new chain with the old data (indexer-and-processing §7.1). Run `pnpm dev:reset` (deletes the local database), then `pnpm db:migrate` and `pnpm db:seed`. A plain `docker compose restart` keeps the chain. |
| `pnpm dev:infra` fails: port 5432 already allocated | Another Postgres is running. Set `POSTGRES_HOST_PORT=5433` in `.env` **and** change `:5432` to `:5433` in the four `DATABASE_URL_*` values, then run `pnpm dev:infra` again. |
| Port 4000/3000/… in use | `ss -ltnp \| grep :4000` (Linux) or `lsof -i :4000` (macOS) shows the process. |
| `POSTGRES_PASSWORD … run pnpm env:init` | `.env` is missing: run `pnpm env:init`. |
| Database login fails after `env:init --force` | The roles still have the old passwords: `pnpm dev:reset`. |
| A service exits with "invalid environment configuration" | Read the listed problems; compare with `.env.example`. |
| `error: cc not found on PATH`, or Rust says ``linker `cc` not found`` | Rust needs a C compiler. Ubuntu or Debian: `sudo apt install build-essential`; macOS: `xcode-select --install`. |
| `node: error while loading shared libraries: libatomic.so.1` | A minimal Linux without this library: `sudo apt install libatomic1`. |
| A second copy of the repository on the same computer shows the data of the first, or its database login fails | Both copies use the Docker project `centrava`, so the same containers and database. Work from one copy, with its `.env`. |
| Stellar container not healthy | `pnpm dev:infra:logs stellar`. The first start takes about 20 seconds. |
| `ERR_PNPM_…` about a version being too new | The supply-chain rule refuses versions younger than 24 hours. Pin the previous version or wait a day. |
| `corepack` errors about pnpm | Install pnpm with `npm install -g pnpm@12.29.0` instead (see prerequisites). |
| `pnpm lint` reports unresolvable `@centrava/…` imports | Run `pnpm build` first. |
