# ADR-0013: Licensing: AGPL-3.0 apps + Apache-2.0 libraries

- **Status:** Deferred (founder, 2026-12-15): decide before the repo is made public; confirm with counsel. The repo stays private and has no LICENSE file until then.
- **Date:** 2026-12-15

## Context
The codebase is open source. The project may later offer a hosted cloud. Integrators embed the
SDK and vault template in their own (often proprietary) systems.

## Decision
`apps/*` and internal packages: AGPL-3.0-only. `packages/sdk`, `packages/stellar`, `contracts/*`,
`examples/*`: Apache-2.0. Docs: CC BY 4.0. DCO for contributions.

## Consequences
- Protects against closed re-hosting of the platform while keeping integration friction-free.
- Some companies avoid AGPL software internally. They can still use the Apache libraries, and
  self-hosting unmodified AGPL is fine for most.
- A future dual-licence model would require a CLA instead of a DCO.

## Alternatives considered
- Apache-2.0 everywhere: maximum adoption, no protection.
- MIT everywhere: same, without a patent grant.
- BSL / source-available: not OSI open source; conflicts with "open source" positioning.
