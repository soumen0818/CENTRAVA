# infra

Everything needed to run Centrava in containers.

| Path | What it is |
|---|---|
| [`compose/docker-compose.yml`](compose/docker-compose.yml) | Local development infrastructure: PostgreSQL 18 and a private Stellar network |
| [`compose/postgres/create-roles.sh`](compose/postgres/create-roles.sh) | Creates the four database roles and the `centrava` database on first start (local only) |
| [`compose/docker-compose.selfhost.yml`](compose/docker-compose.selfhost.yml) | All of Centrava on one server, with TLS and backups. Use it through [`scripts/selfhost.sh`](../scripts/selfhost.sh); see the [guide](../apps/docs/content/docs/self-hosting.mdx) |
| [`compose/docker-compose.tunnel.yml`](compose/docker-compose.tunnel.yml) | Changes the one above for a computer without a public address, behind Tailscale |
| [`monitoring/`](monitoring) | Alert rules with their tests, Prometheus, Alertmanager and Grafana's dashboards for the setup above |
| [`docker/nest-app.Dockerfile`](docker/nest-app.Dockerfile) | Image for the NestJS services: `api`, `indexer`, `worker` |
| [`docker/next-app.Dockerfile`](docker/next-app.Dockerfile) | Image for the Next.js apps: `web`, `docs` |

## Local infrastructure

```bash
pnpm env:init          # once: creates .env with random local passwords
pnpm dev:infra         # starts both containers and waits until they are healthy (~20 s)
pnpm dev:infra:logs    # follow logs; add a service name: postgres | stellar
pnpm dev:infra:down    # stop (database data is kept)
pnpm dev:reset         # stop, delete the database volume, start fresh
```

| Service | Address (host) | Notes |
|---|---|---|
| PostgreSQL 18 | `localhost:5432` | Bound to 127.0.0.1. Port taken? Set `POSTGRES_HOST_PORT` **and** the port in the four `DATABASE_URL_*` values in `.env`. |
| Stellar RPC | `http://localhost:8000/rpc` | Private network, Protocol 30, passphrase `Standalone Network ; February 2017` |
| Friendbot | `http://localhost:8000/friendbot?addr=G…` | Funds any account with test lumens |

**Database roles** (created from the `DATABASE_URL_*` values, so `.env` stays the only source of
truth):

| Role | Used by | Special rights |
|---|---|---|
| `centrava_owner` | migrations | owns the `centrava` database |
| `centrava_app` | api | none: every query goes through row-level security |
| `centrava_system` | indexer, worker | `BYPASSRLS` (processes chain data for all tenants) |
| `centrava_auth` | api (authentication only) | `BYPASSRLS`, but granted only the identity tables and the columns that verify an API key (sign-in and key checks happen before a tenant is known) |
| `centrava_readonly` | analytics, support (optional) | `NOLOGIN` group role; grant it to a separate login when needed |

The script refuses `DATABASE_URL_*` values whose user names differ from the fixed role names,
because migrations grant privileges to those names. Table privileges are granted by migrations
(`pnpm db:migrate`). See
[data model §2](../docs/architecture/data-model.md#2-database-roles-and-rls).

**The Stellar network resets on every restart.** It is a throw-away chain for development and
tests. Horizon is disabled because Centrava talks to Stellar only through RPC.

## Images

```bash
docker build -f infra/docker/nest-app.Dockerfile --build-arg APP=api     --build-arg PORT=4000 -t centrava-api .
docker build -f infra/docker/nest-app.Dockerfile --build-arg APP=indexer --build-arg PORT=4100 -t centrava-indexer .
docker build -f infra/docker/nest-app.Dockerfile --build-arg APP=worker  --build-arg PORT=4200 -t centrava-worker .
docker build -f infra/docker/next-app.Dockerfile --build-arg APP=web     --build-arg PORT=3000 -t centrava-web .
docker build -f infra/docker/next-app.Dockerfile --build-arg APP=docs    --build-arg PORT=3001 -t centrava-docs .
```

Build from the repository root (the build needs the whole workspace). `PORT` only sets the port the
container health check probes; the app itself reads `API_PORT`, `INDEXER_PORT`, `WORKER_PORT` or
`PORT` (Next).

`web` shows the documentation at `/docs` by forwarding to the `docs` container, so give it that
container's address when it starts, for example `DOCS_URL=http://docs:3001` (ADR-0022). Without it,
the links go to the documentation on GitHub.

How the images are hardened:

- **Multi-stage:** build tools, dev dependencies and source code never reach the final image.
- **Non-root:** the app runs as the `node` user; its files are owned by `root`, so the process
  cannot change its own code. Works with `--read-only --cap-drop ALL`.
- **Pinned base:** `node:26.15.0-trixie-slim` by digest; Renovate proposes updates.
- **No install scripts:** dependencies install with `--ignore-scripts`.
- **Health check:** each image probes its own `/healthz`.
- **Small context:** [`.dockerignore`](../.dockerignore) keeps `.env`, `private/`, `.git` and build
  output out of the build.
