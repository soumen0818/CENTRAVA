# @centrava/sdk

@centrava/sdk: the public TypeScript client for the Centrava API.

| | |
|---|---|
| **Status** | Generated typed client (`@centrava/sdk/api`, P5-T14). The handwritten SDK follows in **P9** ([plan](../../docs/plan/implementation-plan.md), [design](../../docs/api/sdk.md)). |
| **Licence** | Apache-2.0 ([LICENSE](LICENSE), ADR-0013) |
| **May import** | nothing internal (published standalone) ([module boundaries](../../docs/engineering/repository-structure.md#2-module-boundaries-enforced-by-dependency-cruiser-in-ci)) |
| **Visibility** | public npm package (published in P9) |

## Scripts

| Command | What it does |
|---|---|
| `pnpm build` | compiles `src/` to `dist/` (ESM + type declarations) |
| `pnpm generate` | regenerates `src/generated/` from `packages/schemas/openapi.json` (root: `pnpm api:contract`); `--check` fails if it is out of date |
| `pnpm typecheck` | type-checks sources and tests |
| `pnpm test` | runs unit tests with Vitest |

## Generated client

`src/generated/` is written by `scripts/generate-client.ts` with
[`@hey-api/openapi-ts`](https://heyapi.dev) from the committed OpenAPI document. Never edit it:
change the route contract in `packages/schemas`, then run `pnpm api:contract` at the repo root
and commit the result. CI fails when the committed client is out of date.

```ts
import { apiKeyAuth, createClient, listDeposits } from "@centrava/sdk/api";

const client = createClient({ baseUrl: "https://api.example.com", auth: apiKeyAuth(apiKey) });
const { data, error } = await listDeposits({ client, query: { limit: "20" } });
```

Use `apiKeyAuth(key)` rather than a plain string, so the key is sent only as a bearer token.
Details: [docs/api/sdk.md §1.1](../../docs/api/sdk.md).
