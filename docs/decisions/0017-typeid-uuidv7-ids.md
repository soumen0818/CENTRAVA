# ADR-0017: TypeID public IDs over UUIDv7 primary keys

- **Status:** Proposed
- **Date:** 2026-12-15

## Context
IDs appear in logs, URLs, support tickets and APIs. Random UUIDv4 keys fragment B-tree indexes,
and bare UUIDs do not say what they identify.

## Decision
Primary keys are `uuid` values generated as UUIDv7 (time-ordered). The API exposes TypeIDs:
`<prefix>_<base32 uuid>` (e.g. `cus_01jfz6…`). Prefixes are listed in data-model §5. Parsing
rejects an ID with the wrong prefix for an endpoint.

## Consequences
- Readable, type-safe, copy-friendly IDs; good index locality; natural time ordering for
  pagination.
- UUIDv7 leaks the creation time (acceptable; not sensitive here).

## Alternatives considered
- Auto-increment integers: enumerable, and leak volume.
- ULID / KSUID: similar benefits; TypeID is UUID-compatible, so Postgres `uuid` columns work
  natively.
