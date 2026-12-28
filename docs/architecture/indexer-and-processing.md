# Indexer and Processing Pipeline

> **Status:** Proposed · **Related:** ADR-0005 (ingest/process split), ADR-0007 (ledger), ADR-0008 (outbox)
> **Implements:** FR-IDX-*, FR-LED-1..4, NFR-1, NFR-5

## 1. Goals

1. **No lost events** within the RPC retention window, and loud failure outside it.
2. **No duplicate business effect**, ever: under crash, restart, replay, duplicate pages or
   concurrent instances.
3. **Explainable**: every deposit links to its raw evidence and decoder version.
4. **Replayable**: decoder or attribution bugs are fixed by replay, not by manual SQL.

## 2. Pipeline

```mermaid
flowchart LR
    rpc[(Stellar RPC)] -->|getEvents page| ingest
    subgraph indexer [apps/indexer]
      ingest[Stage 1: Ingest<br/>TX1]
      process[Stage 2: Process<br/>TX2 per event]
    end
    ingest -->|chain_events + cursor| pg[(PostgreSQL)]
    pg -->|unprocessed chain_events, ordered| process
    process -->|deposits / outflows<br/>journal entries<br/>exceptions<br/>outbox events| pg
```

### Stage 1 — Ingest (TX1)

For each stream (network + destination group):

```
loop:
  acquire/renew lease for stream            -- pg advisory lock; exit if lost
  health = source.health()
  if parseCursor(cursor).nextLedger < health.oldestLedger:   -- retention gap
      set stream.status = 'halted_gap'; raise critical exception; sleep; continue
  page = source.fetch(cursor, filters, limit)
  BEGIN
    INSERT INTO chain_events (...) VALUES (...) ON CONFLICT (network, network_epoch, event_id) DO NOTHING
    UPDATE indexer_streams SET cursor = page.cursor, cursor_ledger = page.nextLedger - 1, updated_at = now()
      WHERE id = :stream AND cursor IS NOT DISTINCT FROM :expected_cursor   -- optimistic check
  COMMIT
  notify processor (LISTEN/NOTIFY 'chain_events')       -- wake-up hint only
  sleep(page.caughtUp and not page.full ? pollInterval : 0)   -- RPC scans ≤ 10,000 ledgers per call
```

Properties:
- Raw events and cursor commit **together**. A crash before COMMIT leaves both unchanged, so the
  page is fetched again. A crash after COMMIT leaves both advanced, so nothing is lost.
- `ON CONFLICT DO NOTHING` on the RPC's globally unique event ID makes duplicate pages harmless.
- Stage 1 does **not** decode business meaning. It only checks that the event is well-formed
  enough to store. This keeps ingestion simple and fast.

Implemented in P4-T02: TX1 is `storePage` in `@centrava/db` (events inserted in chunks of 500 with
`ON CONFLICT DO NOTHING`, the optimistic cursor update also requires `status = 'running'`, and
`pg_notify('chain_events', <stream id>)` runs inside the transaction, so it is delivered only on
commit). If the cursor or status no longer match, the whole transaction rolls back and the worker
stops (`cursor_moved`: another instance is ahead; `not_running`: halted). The loop is
`apps/indexer/src/ingest/ingest-worker.ts`:
- A new stream (no cursor) starts at the first ledger that any of its destinations needs
  (`watch_from_ledger`; earlier payments are never booked). When one is not known, it starts at the **oldest ledger
  the RPC still keeps**, so nothing is missed. On the public testnet, reading those seven days first
  made the first deposit of a new installation wait a minute (2026-12-28). Afterwards the stream
  always continues from the stored cursor.
- After each fetch it checks the lease signal: a worker whose lease was lost never writes.
- It fetches again at once until caught up (the RPC scans at most 10,000 ledgers per call), then
  polls every 2 s. A page that changes nothing (no events, same cursor) is not written; while new
  ledgers close the cursor still moves, one small update per poll, which keeps the lag measurable.
- Source errors (after the source's retries) end the worker; the supervisor releases the stream
  and retries after its cool-down. Halting on a retention gap or reset comes with P4-T03.
- **Watch set (P4-T04).** Every destination of the network epoch is assigned to one live stream
  in `stream_watches`, once, and never moves (moving one could skip its history), at most five per
  stream. Every indexer instance runs the assignment every 5 s (`assignDestinations`: oldest
  first, only running streams, a new stream group when they are full; a transaction-level advisory
  lock serializes instances) and leases a newly created group's stream at once. Destinations are
  watched whatever their status (a paused one still receives payments, FR-DST-4, and money sent to
  an archived one must not be missed). The worker reads its stream's watches before every fetch, so
  a new destination is watched within one poll.
- **Catch-up.** A new watch is `catching_up` from `destinations.watch_from_ledger` (the latest
  ledger when the destination was registered, set by the API, P5-T08; null → the oldest ledger the
  RPC keeps). If the cursor is already past that ledger, the worker rewinds the cursor to just
  before it and marks the watch `watching` in one optimistic transaction (`applyCatchUp`), then
  re-reads from there; events read again are deduplicated. If that ledger is older than the RPC
  keeps, the stream halts with `halted_gap` (never skips). Measured on the local network: a payment
  made before its vault was registered, already behind the cursor, was stored 4.6 s after the
  registration (V51).

### Stage 2 — Process (TX2)

The processor claims unprocessed chain events **in chain order** (`ORDER BY ledger, event_id`)
in small batches. It handles each event in its own transaction:

```
BEGIN
  SELECT ... FROM chain_events WHERE id = :id AND processing_status = 'pending' FOR UPDATE SKIP LOCKED
  decoded = decodeEvent(raw)                       -- pure, versioned
  if decoded.skip  -> mark 'ignored' (reason); COMMIT; continue
  if decoded.error -> mark 'failed'; insert exception(decode_failed); COMMIT; continue

  for each watched destination D involved:
    validate: network == D.network, D.status, amount > 0
    if D is recipient:
       asset_ok = decoded.assetContractId in D.allowlist
       if !asset_ok -> insert exception(unsupported_asset, linked chain_event); continue
       route = lookup deposit_addresses(D, decoded.routing)
       INSERT INTO deposits (... unique key ...) ON CONFLICT DO NOTHING RETURNING id
       if no row returned -> already processed (idempotent); continue
       if route active   -> journal: Dr vault_holdings(D, asset) / Cr customer_liability(route.customer, asset)
                            outbox: deposit.credited
       else              -> journal: Dr vault_holdings / Cr suspense(D, asset)
                            exception(unmatched_deposit, reason); outbox: deposit.unmatched
    if D is sender:
       if decoded.assetContractId has no allow-list entry on D (a disabled entry counts)
          -> insert exception(unsupported_asset, linked chain_event); continue
       INSERT INTO outflows (... unique key ...) ON CONFLICT DO NOTHING RETURNING id
       journal: Dr unclassified_outflow(D, asset) / Cr vault_holdings(D, asset)
       outbox: outflow.detected

  UPDATE chain_events SET processing_status = 'processed', processed_at = now(), decoder_version = :v
COMMIT
```

Properties:
- **One event = one atomic unit**: deposit, journal entry, exception and outbox events commit
  together or not at all.
- **Three idempotency guards**, from strongest to weakest:
  1. `UNIQUE (network, network_epoch, tx_hash, operation_index, event_index, destination_id)`
     on `deposits` and on `outflows` (spec §8.2, enforced in the DB; the table is the direction).
  2. `UNIQUE (source_type, source_id)` on `journal_entries`, so a deposit can only ever have
     one original journal entry.
  3. `UNIQUE (event_key)` on `outbox_events` (e.g. `deposit.credited:dep_…`).
- **Outflows need the allow-list too.** A fake token contract can emit `transfer(from = our vault)`,
  which would otherwise create a false outflow. A *disabled* entry still counts for outflows,
  because tokens received earlier can still leave. The database enforces this with a foreign key.
- Processing in chain order makes balances evolve in the same order as on-chain. It is also
  required for correct "balance as of ledger L" queries.
- A **poison event** (one that keeps failing because of a bug, not a transient error) is marked
  `failed` after N attempts, with an exception. It does **not** block later events. Ordering
  matters for display, but correctness does not depend on it, because every journal entry is
  independent and balanced.

**Implemented in P4-T05** (`packages/db/src/processor/process-event.ts`: `processNextEvent`,
`processPendingEvents`; loop in `apps/indexer/src/processor/`):

- **The decoder is passed in.** `@centrava/db` may not import `@centrava/stellar` (module
  boundaries), so the indexer passes the versioned decoder (`decodeEvent`) as an `EventDecoder`.
  The decoded event must name the stored event (event ID, hash, ledger, operation, contract);
  anything else is a bug and fails the transaction.
- **One event per transaction**, claimed with `ORDER BY ledger, event_id LIMIT 1 FOR UPDATE SKIP
  LOCKED` (the `chain_events_pending_idx` queue).
- **Which destinations count:** those of the event's network epoch whose address is the sender or
  receiver and whose `watch_from_ledger` is not after the event's ledger. Destinations count in
  every status (paused and archived ones still hold real money).
- **The asset** must be a verified catalogue asset with the emitting contract ID. Deposits need an
  *enabled* allow-list entry; outflows need any entry (a disabled asset can still leave). Otherwise
  nothing is posted and the tenant gets an `unsupported_asset` exception (warning), **one open
  exception per destination and contract**: repeats update its details, so a fake token cannot
  flood the queue. Beyond 20 contracts, one collective exception takes the rest (data-model §4.7).
- **Attribution:** a u64 routing ID is looked up among the destination's own deposit addresses
  (IDs above 2^63 − 1 cannot be ours → `unknown_routing_id`); a disabled address gives
  `address_disabled` and the deposit keeps the address for operators; text or bytes memos give
  `unsupported_memo_type`; nothing gives `no_routing_id`. Unmatched deposits post to suspense and
  open an `unmatched_deposit` exception (warning, subject = the deposit); from the 21st open one per
  destination, a collective exception takes the rest (data-model §4.7).
- **Two destinations in one transfer:** same organization (and environment) and both accept the
  asset → **one** outflow row on the sender with an `internal_transfer` entry, and no deposit row
  (spec: recorded once, both legs in one entry). Different organizations → an outflow for one and a
  deposit for the other. A transfer from a destination to itself moves nothing and is `ignored`.
- **Clawbacks** are outflows plus a critical `clawback` exception. Burns are plain outflows.
- **Outbox:** `deposit.credited`, `deposit.unmatched`, `outflow.detected` (with
  `internal_transfer_to` set for internal transfers), and `exception.opened` for each *newly
  opened* tenant exception. The payload column holds the envelope's `data` (`{ "object": … }`),
  with the object in API form (TypeIDs, amounts as strings); event keys are
  `<type>:<object uuid>`; `api_version` `2026-12-15` (`OUTBOX_API_VERSION`).
- **Decode errors:** an event of a verified asset that cannot be decoded is `failed` with a
  critical platform `decode_failed` exception (a real payment may be hidden). The same error from
  any other contract is `ignored` with `last_error` set: such a contract could never create a
  deposit, and escalating it would let anyone flood the exception queue.
- **Poison events:** an event whose transaction throws is rolled back, then `attempts` and
  `last_error` are recorded in a separate transaction; the 5th failure (`DEFAULT_MAX_ATTEMPTS`)
  marks it `failed` with a critical platform `posting_failed` exception, and later events flow. The
  organizations concerned get a notice (§7.2).
  Lost connections (SQLSTATE class 08 or a socket error), serialization failures and deadlocks
  (40), resource errors (53) and shutdowns (57P) are *not* counted against the event.
- **Destinations registered late:** an event stored for one destination and processed *before*
  a second destination in the same transfer was registered is not processed again on its own
  (catch-up re-reads the ledgers, but TX1 keeps the existing row). An audited replay of the range
  (§5) books it for the second destination; proven live in V55. The API requests that replay
  itself once the new destination is committed (P5-T08, V66): any stored event at or after its
  `watch_from_ledger` that names it puts `[watch_from_ledger, last such ledger]` in
  `replay_requests`. Events processed after the commit see the destination anyway.

## 3. Concurrency

- **Ingest:** exactly one active ingester per stream. It holds a Postgres **advisory lock**
  (`pg_try_advisory_lock(hash(stream_id))`) on a dedicated connection. If the connection drops, the
  lock is released and a standby takes over. The optimistic `WHERE cursor = :expected` check
  prevents a stale instance from rewinding the cursor.

  Implemented in P4-T01 (`@centrava/db`: `StreamLease`, `StreamSupervisor`, stream helpers; wired in
  `apps/indexer/src/streams/`):
  - **Lease:** a session advisory lock on a connection of its own, keyed by a domain-separated
    63-bit hash of the stream ID (`sha256("centrava:indexer-stream:<id>")`). "Renewal" is a check
    every 5 s that the lock is still held (via `pg_locks`, with a 5 s query timeout); a failed check,
    a connection error or the connection closing ends the lease at once and aborts the worker.
  - **Supervisor:** every instance ticks every 10 s, lists the network's live streams of the
    current epoch, and tries to lease each `running` one it does not hold. A standby therefore
    takes a stream over within about one tick after its owner dies. Halted streams (`halted_*`) are
    never run, and are given up if they become halted. A failing worker releases its stream and
    this instance waits 30 s before retrying it (another instance may take it meanwhile). Stopping
    (SIGTERM) aborts the workers and releases the leases, so a standby takes over on its next tick.
  - Group 0 of the network's current epoch is created at startup, so a fresh deployment starts
    reading; further groups come with destinations (P4-T04). Until ingestion lands (P4-T02) a
    leased stream is only held.
  - A lease is not a fence: a partitioned instance can learn late that it lost the lock, so TX1's
    optimistic cursor check (P4-T02) is what keeps a stale instance from writing.
- **Process:** can run N workers safely (`FOR UPDATE SKIP LOCKED`), but the MVP runs 1 worker
  per network for strict ordering. Unique constraints remain the final guard against any
  concurrency bug.

  Implemented in P4-T05: every indexer instance runs a `ProcessorLoop`, but only the holder of the
  network's **processor lease** processes (a `StreamLease` on the advisory lock
  `sha256("centrava:processor:<network>")`, checked every 5 s). Standbys try every 10 s, so a
  standby takes over about 10 s after the holder dies (measured 9.0 s, V53). The holder drains the
  queue (100 events per batch), then waits for a `chain_events` notification (`LISTEN` on a
  connection of its own) or 1 s, whichever is first. A notification that arrives during a batch
  is remembered, and a dropped listener is reconnected while polling covers the gap. An event to
  retry or a database error backs off (full jitter, 1 s doubling to 30 s). The network epoch is
  read before every batch.

## 4. State model

Separate dimensions instead of one overloaded status (spec §6.5):

### 4.1 `chain_events.processing_status`

```mermaid
stateDiagram-v2
    [*] --> pending: ingested (TX1)
    pending --> processed: TX2 success
    pending --> ignored: not relevant (e.g. fee event)
    pending --> failed: decode/validation error after N attempts
    failed --> pending: replay requested (audited)
    processed --> pending: replay requested (audited; idempotent)
```

### 4.2 Deposit dimensions

| Dimension | Values | Notes |
|---|---|---|
| `chain_status` | `observed`, `confirmed` | On Stellar, an event from a closed ledger in a successful tx is `confirmed` at once. `observed` is reserved for future sources (streaming, other chains). |
| `attribution_status` | `attributed`, `unmatched`, `manually_attributed` | `manually_attributed` only via audited action (Beta) |
| `posting_status` | `posted`, `failed` | Always `posted` in the normal flow, to customer or suspense |
| `reconciliation_status` | `unreconciled`, `reconciled`, `discrepancy` | Set by reconciliation runs covering the deposit's ledger |

**Derived display status** (API field `status`, UI badge), in priority order:
`failed` > `unmatched` > `credited` (attributed + posted) > `confirmed`. Reconciliation is shown
as a separate badge, never mixed into `status`.

## 5. Replay

- **Scope:** network + epoch + ledger range (at most `MAX_REPLAY_LEDGERS` = 500,000), optionally
  one destination (then only events whose topics name its address, `addressTopic`). Every request
  needs a non-blank reason and is written to `replay_requests` **and** `audit_logs`
  (`indexer.replay_requested`) in one transaction (spec §8.5).
- **Who:** today a Centrava platform operator, with `pnpm db:replay` (system role, see
  [local development](../engineering/local-development.md)). The tenant API with the
  `indexer:replay` permission (owner/admin) comes with the API phase.
- **Mechanism (implemented in P4-T07, `packages/db/src/processor/replay.ts`):** before each batch
  the processor claims pending requests (`FOR UPDATE SKIP LOCKED`, oldest first), sets the matching
  stored `chain_events` back to `pending` with `attempts = 0` and no `last_error` (a `failed` event
  gets a fresh start), and completes the request with `affected_count`. The events are already
  stored: nothing is fetched again.
- **Reprocessing compares, never rewrites.** For each destination that already has a deposit or
  outflow from the event, the new decode is compared fact by fact (amount, asset, sender,
  receiver, and routing for deposits). Same facts → nothing happens, so replaying a range twice
  changes no balance. Different facts, or an event that now decodes to nothing or to an error →
  a critical `replay_divergence` exception per recorded row (details hold both versions,
  including `decoder_version`), and **no** posting for that event; a human decides and corrects
  with a new entry. A newer decoder version that decodes to the same facts is not a divergence.
- **New rows only for destinations that have none:** a destination registered after the first
  processing gets its deposit or outflow. An internal transfer stays internal; when one side was
  already booked as a plain outflow or deposit, the other side is booked plainly too, so the money
  is never counted twice.
- **Re-ingest** (fetching again from RPC) is a separate, rarer operation: move a stream's cursor
  back, within retention, with audit.

## 6. Backfill (Beta)

For ranges older than RPC retention:
1. Create a temporary stream with `source = ledger_meta` and a fixed `[start, end]` range.
2. Ingest through the same Stage 1 code path (`ON CONFLICT DO NOTHING` deduplicates overlap).
3. Stage 2 processes normally.
4. The gap exception is resolved only after a reconciliation run passes for the affected
   destinations.

## 7. Error handling

| Class | Examples | Handling |
|---|---|---|
| Transient | RPC timeout, 5xx, rate limit, DB connection reset, serialization failure | retry with exponential backoff + jitter (cap 30 s); counters + alert if sustained > 5 min |
| Permanent per event | malformed event, unknown shape | mark `failed`, raise exception, continue |
| Stream-fatal | retention gap, network passphrase mismatch, testnet reset | halt stream, critical exception, page an operator; never auto-skip |
| Bug | invariant violation in ledger (unbalanced entry) | the transaction rolls back automatically (DB constraint); event `failed`; critical exception |

### 7.1 Gaps and resets (implemented in P4-T03)

The ingest worker never skips ledgers. It halts the stream and opens a **critical platform
exception**, in one transaction (`haltStream` in `@centrava/db`), when:

| Condition | Detected by | Stream status | Exception |
|---|---|---|---|
| Retention gap: the RPC no longer keeps the ledgers the cursor needs | a `retention_gap` answer to the fetch (the RPC's own range) | `halted_gap` | `indexer_gap` |
| Reset while running: the network is far behind the cursor | `ahead_of_node` (after the source's retries) with a shortfall over 100 ledgers; smaller shortfalls are a lagging node and are retried | `halted_reset` | `indexer_reset` |
| Reset while the indexer was down, and the new chain already grew past the cursor | on every worker start, the stream's newest stored event is looked up with an exact filter (its contract and topics, from its ledger): gone or another transaction hash | `halted_reset` | `indexer_reset` |

Details carry the evidence (ledgers, cursor, RPC origin). Exceptions belong to the platform
organization (`PLATFORM_ORGANIZATION_ID`, migration 0012) in the network's environment, one open
exception per stream and reason (repeats update it). The halt only applies while the stream is
still running at the expected cursor, so a stale instance cannot halt a stream another instance
moved on. A halted stream is never leased again until an operator changes its status. A brand-new
stream (no cursor) is never halted for a gap: if the oldest ledger moves between the health check
and the fetch, it asks again.

Limits: the same-chain check needs at least one stored event that is still inside the RPC's
retention window. A stream that never stored an event cannot tell a reset whose new chain already
passed its cursor while the indexer was down; on testnet that takes months, on the local network
about an hour and a half (recreate the local database too; see local-development).

### 7.2 Notices to affected organizations (implemented in P8-T04)

Platform exceptions are invisible to tenants, so each affected organization gets its own exception, in
the same transaction, announced as `exception.opened`. It holds only what concerns that organization,
never the RPC, the stream, the internal error or another tenant.

| Platform exception | Who is told | Notice |
|---|---|---|
| `indexer_gap`, `indexer_reset` | every organization with a destination on the stopped stream | same type, critical: network, their destinations, last ledger read. The dedupe key holds the cursor: stopping again at the same place is the same notice, a later stop is a new one |
| `posting_failed` | the owner of each destination the event names, if the asset is verified and on its allow-list | same type, critical: destination, direction, amount, transaction |
| `decode_failed` | nobody: the event cannot be read, so its parties are unknown | a missing payment shows as a difference in the next reconciliation |

Resuming a stream (`pnpm db:resume-stream`) adds the operator's reason to the trail of the platform
exception, and a note to each open notice that reading started again. Notices are never closed
automatically: a reconciliation shows whether something is missing, and a person decides. A destination
registered while its stream is stopped gets no notice; `GET /v1/indexer/status` shows the halt.

There is no command to close a platform exception yet.

**Operator runbook:**
- `halted_gap`: fetch the missing ledgers from an archive-capable source (backfill, Beta), or,
  for testnet only, accept the loss in writing (the `--reason` below lands on the exception); then set the stream back to
  `running` with `pnpm db:resume-stream --network <n> --group <g> --requested-by <user uuid>
  --actor <name> --reason <why>` (audited as `indexer.stream_resumed`; it keeps the cursor). Never
  move the cursor past ledgers that were not read.
- `halted_error` or `paused`: fix the cause, then resume the same way.
- The command refuses `halted_reset` (a reset needs a new network epoch, below), a stream that
  is already running, and an empty reason. Tenants see the effect in `GET /v1/indexer/status`.
- `halted_reset`: confirm the reset (`getHealth` on several RPCs). Testnet: start a new network
  epoch per stellar-integration §9 (tooling arrives with that runbook). Local network: run
  `pnpm dev:reset` (deletes the local database) and seed again.
## 8. Metrics (Prometheus names)

| Metric | Type | Alert |
|---|---|---|
| `centrava_indexer_latest_network_ledger{network}` | gauge | — |
| `centrava_indexer_cursor_ledger{network,stream}` | gauge | — |
| `centrava_indexer_lag_ledgers{network,stream}` | gauge | > 60 for 5 min (≈ 5 min behind) |
| `centrava_indexer_retention_headroom_ledgers{network,stream}` | gauge | < 17,280 (≈ 1 day of headroom left) |
| `centrava_processor_pending_events{network}` | gauge | > 1,000 for 10 min |
| `centrava_processor_events_total{result}` | counter | `failed` rate > 0 |
| `centrava_deposits_total{network,attribution}` | counter | spike in `unmatched` |
| `centrava_processor_replay_divergences_total{network}` | counter | any increase |
| `centrava_rpc_request_duration_seconds{method,outcome}` | histogram | p95 > 5 s |
| `centrava_stream_status{network,stream,status}` | gauge | any `halted_*` |
| `centrava_indexer_leases_held{network,lease}` | gauge | no processor holder for 2 min |
| `centrava_indexer_dependency_up{network,dependency}` | gauge | 0 for 2 min (`rpc` or `database` unreachable) |

`GET /healthz` (liveness) and `GET /readyz` (readiness) on a small internal HTTP port.

**Implemented in P4-T08** (`apps/indexer/src/metrics/`, `packages/db/src/indexer/monitor.ts`):

- **One sampler, no work per request.** Every 5 s the indexer reads the database (live streams of
  the current epoch with their watch counts, and the processor queue length) and the RPC
  (`getHealth`). Scrapes and probes read the last sample, so they never wait on, or add load to,
  the database or the RPC.
- **Who reports what.** Gauges about the network and its streams are the same on every instance,
  holder or standby: use `max()` in alerts. `processor_events_total`, `deposits_total`,
  `replay_divergences_total`, the RPC histogram and `leases_held` are per instance: use `sum()`.
  `leases_held` is read at scrape time, so a takeover shows at once. The `stream` label is the
  destination group (`0`, `1`, …), as in halt titles ("stream 0").
- **Meanings.** Lag = latest ledger − cursor ledger. Headroom = cursor + 1 − oldest ledger the RPC
  keeps: how many ledgers can close before the next one to read is gone (negative: already gone).
  Streams without a cursor have no lag or headroom series. Deposits count new rows only, so a
  replay that changes nothing adds nothing. RPC durations include the source's own retries and
  fallbacks (what the indexer waited), labelled `ok` or `error`.
- **An outage is not lag.** While the RPC does not answer, the network's latest ledger is unknown and
  the lag series is absent, so `IndexerLagHigh` cannot fire; while the database does not answer, the
  other gauges keep their last values. `centrava_indexer_dependency_up` turns 0 at the next sample
  and has its own alert (`IndexerDependencyDown`). Found by the reliability suite (P10-T01).
- **Time to credit.** `centrava_deposit_credit_delay_seconds` measures each new deposit from its ledger's
  close to its commit. After an outage, a replay or a new vault it shows the delay that really was.
- **Liveness** (`/healthz`) only says the process runs: a slow database must never get it
  restarted.
- **Readiness** (`/readyz`, 200 or 503, JSON with `checks`, `role` and `lagLedgers`): the last
  database and RPC samples succeeded, the sample is fresh (younger than 15 s), and every stream
  this instance holds is at most 60 ledgers behind (`READY_MAX_LAG_LEDGERS`). A held stream that
  watches no destination is idle, not behind. **A standby holding no lease is ready**: "lease
  held" is reported in `role`, not required, because a rolling deploy waits for the new instance to
  be ready before stopping the old one, and the new one cannot get the lease while the old one
  holds it. Error details go to the log, never into the response.

## 9. Testing requirements (summary; full list in testing-strategy)

- Property-based tests: random sequences of duplicate, out-of-order and replayed events produce
  exactly one deposit and one journal entry per unique event, and all balances sum correctly
  (implemented in P4-T09; details in testing-strategy §2.3).
- Crash-injection tests: kill the process (or throw) at every step boundary in TX1/TX2; after
  restart, the end state equals the no-crash end state (implemented in P4-T10: 222 boundaries,
  two failure modes; testing-strategy §2.5).
- Gap test: a fake `ChainSource` whose `oldestLedger` passes the cursor → stream halts, exception
  raised, no skip.
- Local-network integration test: real quickstart network, real SAC transfers to W addresses,
  end to end to a webhook received by a test HTTP server.
