# ADR-0005: Two-stage indexer (ingest / process) behind a ChainSource

- **Status:** Proposed
- **Date:** 2026-12-15

## Context
The indexer must never lose or double-apply events across crashes, restarts, duplicate RPC pages
and replays. RPC history is bounded (~7 days by default). Decoder bugs must be fixable after the
fact.

## Decision
- **Stage 1 (ingest):** fetch from a `ChainSource`; in one DB transaction, insert raw
  `chain_events` (`ON CONFLICT DO NOTHING` on the RPC event ID) and advance the cursor.
- **Stage 2 (process):** for each pending raw event, in one transaction: decode (versioned) →
  validate → attribute → insert deposit/outflow (unique event key) → journal entry → exceptions →
  outbox → mark processed.
- `ChainSource` has two implementations: `RpcEventSource` (MVP, `getEvents`) and
  `LedgerMetaSource` (Beta, for backfill and scale).
- One active ingester per stream through a Postgres advisory-lock lease. Gap detection halts the
  stream; it never skips.

## Consequences
- Each stage is crash-safe on its own; replay = reset `processing_status`.
- Raw evidence is kept forever (storage cost accepted; it is the audit trail).
- Two moving parts instead of one, but each is simple.

## Alternatives considered
- Single-stage (decode and post during fetch, advance cursor after commit; spec §8.3): workable,
  but couples fetch speed with processing, and replay requires re-fetching from RPC (impossible
  beyond retention).
- Horizon streaming: legacy API, not the recommended path for Soroban-era events.
