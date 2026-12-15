# ADR-0012: Integer amounts: NUMERIC(39,0), bigint, strings in JSON

- **Status:** Proposed
- **Date:** 2026-12-15

## Context
SEP-41 / SAC amounts are `i128`. JavaScript `number` is exact only up to 2^53. `BIGINT` is
64-bit. Spec §8.4: never floating point, never silent rounding.

## Decision
Store raw units as `NUMERIC(39,0)` (fits the i128 range). Use `bigint` in TypeScript (branded
`RawAmount`). Serialise as decimal strings in JSON. Asset `decimals` are metadata; formatting is
exact string arithmetic. Routing IDs: `bigint` in DB (allocated ≤ 2^63−1), strings in JSON.

## Consequences
- No precision bugs by construction; lint rules forbid `Number`/`parseFloat` in money code.
- Clients must handle string amounts (documented; the SDK provides helpers).

## Alternatives considered
- `BIGINT` cents/stroops: insufficient for i128 tokens.
- Decimal libraries with floats: unnecessary; integers are exact.
