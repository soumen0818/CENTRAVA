# ADR-0008: Postgres-backed jobs (pg-boss) + transactional outbox; no Redis in MVP

- **Status:** Proposed
- **Date:** 2026-12-15

## Context
Webhooks must be sent if and only if the corresponding ledger change committed. The spec allows
Postgres-backed jobs initially (§12.2).

## Decision
Domain changes write `outbox_events` in the **same transaction**. The worker fans events out to
`webhook_deliveries` and processes them with `FOR UPDATE SKIP LOCKED`. Scheduled and background
jobs (reconciliation, housekeeping) use pg-boss. Redis/BullMQ is not used in the MVP.

## Consequences
- Exactly-once *recording* of events and at-least-once delivery, with no dual-write problem.
- One fewer service to run and self-host.
- Postgres carries queue load; fine at expected volumes. Monitor and revisit.

## Alternatives considered
- BullMQ + Redis: mature, but a second datastore, and enqueue is not atomic with the DB
  transaction (dual-write risk).
- Hosted webhook service (Svix): excellent, but adds a vendor dependency for an open-source core.
