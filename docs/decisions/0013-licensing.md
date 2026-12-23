# ADR-0013: Licensing: AGPL-3.0 apps + Apache-2.0 libraries

- **Status:** Accepted (founder, 2026-12-23). Was deferred on 2026-12-15; a check with counsel before the first stable release is still recommended.
- **Date:** 2026-12-15 (proposed), 2026-12-23 (accepted)

## Context
The codebase is open source. The project may later offer a hosted cloud. Integrators embed the
SDK and vault template in their own (often proprietary) systems.

## Decision
`apps/*` and internal packages: AGPL-3.0-only. `packages/sdk`, `packages/stellar`, `contracts/*`,
`examples/*`: Apache-2.0. Docs: CC BY 4.0. DCO for contributions.

**Made precise on acceptance (2026-12-23):**
- `packages/core` is Apache-2.0 too: the published `@centrava/stellar` bundles parts of it
  (ADR-0018), and an Apache package may not ship AGPL code. Rule: **any internal package bundled
  into an Apache-2.0 package must itself be Apache-2.0.**
- The root `LICENSE` is AGPL-3.0 (the default for everything not listed). `packages/core`,
  `packages/sdk`, `packages/stellar` and `contracts/` carry an Apache-2.0 `LICENSE`; `docs/` carries
  CC BY 4.0. Each `package.json` (and the contracts' `Cargo.toml`) declares its licence.
- `pnpm lint:licenses` (`scripts/check-licenses.ts`, part of `pnpm lint` and CI) checks the
  declarations and that production dependencies are compatible: permissive only for Apache
  packages; for AGPL packages also LGPL, MPL-2.0 and GPL-3.0-compatible licences. Unknown
  licences fail until a person reviews them.
- No per-file SPDX headers for now: the folder `LICENSE` files and manifests are authoritative.

## Consequences
- Protects against closed re-hosting of the platform while keeping integration friction-free.
- Some companies avoid AGPL software internally. They can still use the Apache libraries, and
  self-hosting unmodified AGPL is fine for most.
- A future dual-licence model would require a CLA instead of a DCO.

## Alternatives considered
- Apache-2.0 everywhere: maximum adoption, no protection.
- MIT everywhere: same, without a patent grant.
- BSL / source-available: not OSI open source; conflicts with "open source" positioning.
