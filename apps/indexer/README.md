# @centrava/indexer

Reads Stellar token events (ingest, TX1) and processes them into deposits and ledger entries (TX2).
Design: [indexer-and-processing](../../docs/architecture/indexer-and-processing.md).

| | |
|---|---|
| **Status** | Done: health and metrics endpoints (P1), stream manager with leases and standby takeover (P4-T01), ingest TX1 (P4-T02), gap and reset detection (P4-T03), destination watch set with catch-up (P4-T04), Stage 2 processor (P4-T05), poison events (P4-T06), audited replays (P4-T07), metrics and readiness (P4-T08), pipeline property test (P4-T09) and crash-injection suite (P4-T10), both in `packages/db`, and the local-network end-to-end test (P4-T11, `test/integration/local-network.test.ts`, run by `pnpm test:chain`). The whole indexer under failure (P10-T01, `test/reliability`, run by `pnpm test:reliability` and every night in CI) ([plan](../../docs/plan/implementation-plan.md)) |
| **Port** | `INDEXER_PORT` (default 4100): `/healthz`, `/readyz` (503 when not ready; a standby is ready), `/metrics` (internal only). See [indexer-and-processing §8](../../docs/architecture/indexer-and-processing.md#8-metrics-prometheus-names) |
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

## Ingest (Stage 1)

`src/ingest/ingest-worker.ts` runs each leased stream: fetch the next page of events for the
watched destinations (`RpcEventSource`), then store events and cursor together in one transaction
(`storePage`), which also notifies the processor. A new stream starts at the oldest ledger the RPC
still keeps. A crash before the commit means the page is fetched again; after it, nothing is
lost; repeated events never create duplicates. At startup the indexer checks that every RPC is on
the configured network and protocol, and refuses to start otherwise.

## Which destinations each stream watches

Every 5 s each instance assigns new destinations to streams (five per stream, never moved later,
a new stream group when needed). A stream's worker reads its watches before every fetch, so a new
destination is watched within seconds. If the stream's cursor is already past the destination's
first ledger (`watch_from_ledger`), the worker rewinds and re-reads from there, so a payment made
right after registration is never missed.

## Processing (Stage 2)

Stored events become deposits, outflows, journal entries, exceptions and outbox events, one event
per transaction (TX2), in chain order. Only one instance processes a network at a time: it holds
the network's processor lease, and the others take over within about 10 s if it dies. It wakes up
on the `chain_events` notification that ingest sends, and polls every second in case one is
missed. An event that keeps failing is retried with backoff and set aside after 5 attempts with a
critical exception, so it never blocks the events after it.

| Source | What it does |
|---|---|
| `src/processor/processor-loop.ts` | lease, drain, wait for a notification or the poll interval, back off on failures |
| `src/processor/database-processor.ts` | wiring: `decodeEvent` from `@centrava/stellar`, `processPendingEvents` and the lease from `@centrava/db`, the `LISTEN` connection |

What each event becomes is described in
[indexer-and-processing §2](../../docs/architecture/indexer-and-processing.md#stage-2--process-tx2).

## Gaps and resets: halt, never skip

If the RPC no longer keeps the ledgers a stream needs, or the network was reset, the worker sets
the stream to `halted_gap` / `halted_reset` and opens a critical platform exception; the stream
then waits for an operator ([runbook](../../docs/architecture/indexer-and-processing.md#71-gaps-and-resets-implemented-in-p4-t03)).
Every time a worker starts it also checks that the stream's newest stored event is still on chain
with the same transaction, so an old and a new chain are never mixed.

## Scripts

| Command | What it does |
|---|---|
| `pnpm dev` | runs the indexer with `../../.env`, restarting on changes |
| `pnpm build` / `pnpm start` | builds to `dist/` / runs the build |
| `pnpm test` | unit tests (Vitest); the lease and supervisor integration tests live in `@centrava/db` |
