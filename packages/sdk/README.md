# @centrava/sdk

@centrava/sdk: the public TypeScript client for the Centrava API.

| | |
|---|---|
| **Status** | Skeleton (Phase 1). Implemented in **P9** ([plan](../../docs/plan/implementation-plan.md)). |
| **Licence** | Apache-2.0 ([LICENSE](LICENSE), ADR-0013) |
| **May import** | nothing internal (published standalone) ([module boundaries](../../docs/engineering/repository-structure.md#2-module-boundaries-enforced-by-dependency-cruiser-in-ci)) |
| **Visibility** | public npm package (published in P9) |

## Scripts

| Command | What it does |
|---|---|
| `pnpm build` | compiles `src/` to `dist/` (ESM + type declarations) |
| `pnpm typecheck` | type-checks sources and tests |
| `pnpm test` | runs unit tests with Vitest |
