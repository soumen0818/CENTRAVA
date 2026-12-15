# @centrava/ledger

Pure double-entry domain and reconciliation math. No I/O.

| | |
|---|---|
| **Status** | Skeleton (Phase 1). Implemented in **P2** ([plan](../../docs/plan/implementation-plan.md)). |
| **May import** | core ([module boundaries](../../docs/engineering/repository-structure.md#2-module-boundaries-enforced-by-dependency-cruiser-in-ci)) |
| **Visibility** | internal (`private: true`) |

## Scripts

| Command | What it does |
|---|---|
| `pnpm build` | compiles `src/` to `dist/` (ESM + type declarations) |
| `pnpm typecheck` | type-checks sources and tests |
| `pnpm test` | runs unit tests with Vitest |
