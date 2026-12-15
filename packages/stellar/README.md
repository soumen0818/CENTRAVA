# @centrava/stellar

Stellar codec, routing strategies, versioned event decoders and chain sources.

| | |
|---|---|
| **Status** | Skeleton (Phase 1). Implemented in **P3** ([plan](../../docs/plan/implementation-plan.md)). |
| **May import** | core (+ @stellar/stellar-sdk) ([module boundaries](../../docs/engineering/repository-structure.md#2-module-boundaries-enforced-by-dependency-cruiser-in-ci)) |
| **Visibility** | internal (`private: true`) |

## Scripts

| Command | What it does |
|---|---|
| `pnpm build` | compiles `src/` to `dist/` (ESM + type declarations) |
| `pnpm typecheck` | type-checks sources and tests |
| `pnpm test` | runs unit tests with Vitest |
