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

## 3. Concurrency

- **Ingest:** exactly one active ingester per stream. It holds a Postgres **advisory lock**
  (`pg_try_advisory_lock(hash(stream_id))`) on a dedicated connection. If the connection drops, the
  lock is released and a standby takes over. The optimistic `WHERE cursor = :expected` check
  prevents a stale instance from rewinding the cursor.
- **Process:** can run N workers safely (`FOR UPDATE SKIP LOCKED`), but the MVP runs 1 worker
  per network for strict ordering. Unique constraints remain the final guard against any
  concurrency bug.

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

- **Scope:** network + ledger range (+ optional destination). Permission:
  `indexer:replay` (owner/admin, and Centrava platform operators for global streams).
- **Mechanism:** set `processing_status = 'pending'` for matching `chain_events` (they are
  already stored). The processor reprocesses them. Unique constraints make already-applied events
  no-ops. Events whose decoded result has *changed* (e.g. after a decoder fix) are detected by
  comparing `decoder_version`. They create a `replay_divergence` exception for human review,
  never an automatic ledger change.
- **Re-ingest** (fetching again from RPC) is a separate, rarer operation: move a stream's cursor
  back, within retention, with audit.
- Every replay is recorded in `replay_requests` with actor, reason, range and outcome (spec §8.5).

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
| `centrava_rpc_request_duration_seconds{method}` | histogram | p95 > 5 s |
| `centrava_stream_status{network,stream,status}` | gauge | any `halted_*` |

`GET /healthz` (liveness) and `GET /readyz` (lease held, DB reachable, RPC reachable, lag below
threshold) on a small internal HTTP port.

## 9. Testing requirements (summary; full list in testing-strategy)

- Property-based tests: random sequences of duplicate, out-of-order and replayed events produce
  exactly one deposit and one journal entry per unique event, and all balances sum correctly.
- Crash-injection tests: kill the process (or throw) at every step boundary in TX1/TX2; after
  restart, the end state equals the no-crash end state.
- Gap test: a fake `ChainSource` whose `oldestLedger` passes the cursor → stream halts, exception
  raised, no skip.
- Local-network integration test: real quickstart network, real SAC transfers to W addresses,
  end to end to a webhook received by a test HTTP server.
