# @centrava/indexer

Reads Stellar token events (ingest, TX1) and processes them into deposits and ledger entries (TX2).
Design: [indexer-and-processing](../../docs/architecture/indexer-and-processing.md).

| | |
|---|---|
| **Status** | Done: health and metrics endpoints (P1), stream manager with leases and standby takeover (P4-T01). Next: ingest TX1 (P4-T02) ([plan](../../docs/plan/implementation-plan.md)) |
| **Port** | `INDEXER_PORT` (default 4100): `/healthz`, `/readyz`, `/metrics` (internal only) |
| **Database role** | `centrava_system` (`DATABASE_URL_SYSTEM`) |

## Running several instances

Run as many instances as you like against the same database: each stream is ingested by exactly
one of them. An instance leases a stream with a PostgreSQL advisory lock on a connection of its own;
if the instance dies, PostgreSQL frees the lock and another instance takes the stream on its next
check (every 10 s). `SIGTERM` releases the leases first, so a standby takes over at once.

| Source | What it does |
|---|---|
| `src/streams/stream-manager.ts` | ensures the network's first stream, starts the supervisor, logs lease events |
| `src/streams/streams.module.ts` | Nest wiring: starts on bootstrap, stops (releasing leases) on shutdown. Only `main.ts` enables it (`AppModule.register(env, { streams: true })`), so HTTP tests need no database |

Until ingestion lands (P4-T02), a leased stream is only held.

## Scripts

| Command | What it does |
|---|---|
| `pnpm dev` | runs the indexer with `../../.env`, restarting on changes |
| `pnpm build` / `pnpm start` | builds to `dist/` / runs the build |
| `pnpm test` | unit tests (Vitest); the lease and supervisor integration tests live in `@centrava/db` |
