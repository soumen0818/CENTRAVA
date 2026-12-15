# @centrava/config

Shared configuration for every package and app in the monorepo.

| Export | Use it from | Purpose |
|---|---|---|
| `@centrava/config/tsconfig/base.json` | other bases | strict compiler flags from [coding standards](../../docs/engineering/coding-standards.md#2-typescript) |
| `@centrava/config/tsconfig/library.json` | `packages/*` | ESM library compiled to `dist/` (`erasableSyntaxOnly`) |
| `@centrava/config/tsconfig/nestjs.json` | `apps/api`, `apps/indexer`, `apps/worker` | adds legacy decorators + `emitDecoratorMetadata` (required by NestJS) |
| `@centrava/config/tsconfig/nextjs.json` | `apps/web`, `apps/docs` | bundler resolution, JSX, DOM libs |
| `@centrava/config/vitest` | library `vitest.config.ts` | shared test settings |
| `@centrava/config/vitest/nestjs` | NestJS app `vitest.config.ts` | SWC transform so decorator metadata works in tests |

Lint and format rules live in the root [`biome.json`](../../biome.json); module boundary rules in
[`.dependency-cruiser.cjs`](../../.dependency-cruiser.cjs).
