# TypeScript SDK — `@centrava/sdk`

> **Status:** Proposed · **Phase:** 9 (types generated from Phase 5 onward) · **License:** Apache-2.0 (proposed)

## 1. Principles

- **Thin.** The API is the source of truth. The SDK adds types, ergonomics, retries and webhook
  verification, never business logic (spec §11.4).
- **Zero heavy dependencies.** Uses global `fetch` (Node ≥ 20, Bun, Deno, edge runtimes). No
  Stellar SDK dependency.
- **Typed from the contract.** A typed client is generated from the committed `openapi.json`
  with `@hey-api/openapi-ts` (done in P5-T14, see §1.1). A thin handwritten client (P9-T01)
  wraps it for a polished developer experience.
- **Server-side only.** The `Centrava` class (P9) uses secret keys. It refuses to run in a
  browser unless `dangerouslyAllowBrowser: true` is set (common industry practice). The
  generated layer holds no key of its own; the dashboard uses it in the browser with its
  session cookie.
- Semantic versioning with Changesets. Each SDK release declares the API version it targets.

### 1.1 Generated layer (`@centrava/sdk/api`, P5-T14)

- `packages/sdk/scripts/generate-client.ts` runs `@hey-api/openapi-ts` (exact version pinned)
  on `packages/schemas/openapi.json` and writes `packages/sdk/src/generated/`, which is committed
  and never edited by hand. `pnpm api:contract` regenerates the contract and this client
  together; CI runs `pnpm --filter @centrava/sdk generate --check` and fails when the committed
  copy differs.
- Output: `types.gen.ts` (every schema, request, response and error type; money is `string`),
  `sdk.gen.ts` (one function per operation, named by `operationId`) and the hey-api **fetch
  client runtime**, copied into `client/` and `core/` so the package needs no runtime
  dependency.
- The runtime is third-party code, type-checked upstream but not written for our
  `exactOptionalPropertyTypes`. The generator marks those files `// @ts-nocheck` (like
  `skipLibCheck` for `node_modules`), and Biome, knip and the circular-import rule skip them.
  Everything generated from our contract stays fully type-checked. The runtime is MIT-licensed;
  each copied file names the licence and `packages/sdk/THIRD_PARTY_NOTICES.md` (published with
  the package) carries the full notice.
- `src/api.ts` is the `@centrava/sdk/api` entry: the generated functions and types,
  `createClient`, and `apiKeyAuth(key)`. Every operation lists two credentials (bearer API key
  and the dashboard session cookie), and a plain string `auth` would be sent for both, putting
  the key in a `Cookie` header as well. `apiKeyAuth` answers only the bearer scheme.
- Create one client per API key and pass it to every call. Do not configure the shared default
  client, because one process may serve several keys:

```ts
import { apiKeyAuth, createClient, getDeposit } from '@centrava/sdk/api';

const client = createClient({ baseUrl: 'https://api.example.com', auth: apiKeyAuth(process.env.CENTRAVA_API_KEY!) });
const { data, error } = await getDeposit({ client, path: { id: 'dep_…' } }); // error: typed Problem
```

- The dashboard (`apps/web/lib/api-client.ts`) creates its client with base URL `/api` (the
  same-origin proxy, ADR-0015) and the `Centrava-Environment` and `Centrava-Organization` headers. The browser sends the
  session cookie, and no token is stored in the client.
- Known gap for P9: query parameters are typed as on the wire (`limit?: string`); the
  handwritten resources will accept numbers.

## 2. Usage (planned, P9)

```ts
import { Centrava } from '@centrava/sdk';

const centrava = new Centrava({ apiKey: process.env.CENTRAVA_API_KEY! }); // ck_test_… → testnet

const customer = await centrava.customers.create({ external_ref: 'user_8842' });

const address = await centrava.depositAddresses.create(
  { customer: customer.id, destination: 'dst_01jf…' },
  { idempotencyKey: crypto.randomUUID() },   // auto-generated if omitted
);
console.log(address.address); // W…

for await (const dep of centrava.deposits.list({ customer: customer.id, status: 'credited' })) {
  console.log(dep.amount_formatted, dep.asset.symbol);  // auto-pagination
}
```

### Webhook verification

```ts
import { verifyWebhook } from '@centrava/sdk/webhooks';

// Express: use express.raw({ type: 'application/json' }) for this route. Signatures cover RAW bytes.
app.post('/webhooks/centrava', express.raw({ type: 'application/json' }), (req, res) => {
  let event;
  try {
    event = verifyWebhook({ payload: req.body, headers: req.headers, secret: process.env.CENTRAVA_WEBHOOK_SECRET! });
  } catch {
    return res.sendStatus(400);
  }
  res.sendStatus(204);                   // ack fast
  queue.enqueue(event);                  // process async, dedupe on event.id
});
```

`verifyWebhook` implements Standard Webhooks verification: multiple signatures, constant-time
compare, 5-minute tolerance. Its test suite runs against the Standard Webhooks reference
library's vectors.

## 3. Features

| Feature | Behaviour |
|---|---|
| Retries | automatic for network errors, `429` (honours `Retry-After`) and `5xx`; exponential backoff + jitter; max 2 retries; **same Idempotency-Key** across retries |
| Timeouts | default 30 s, configurable |
| Errors | `CentravaError` subclasses by status (`AuthenticationError`, `PermissionError`, `NotFoundError`, `ConflictError`, `RateLimitError`, `ApiError`), each with `code`, `requestId`, `problem` |
| Money helpers | `formatAmount(raw: string, decimals: number): string` and `parseAmount(display: string, decimals: number): string`. Exact string arithmetic over `bigint`, never `Number`. |
| Pagination | `list()` returns a page; async iteration auto-paginates |
| Request IDs | every response object exposes `lastResponse.requestId` |
| Telemetry | none by default |

## 4. Package layout

```
packages/sdk/
├── src/
│   ├── client.ts            # Centrava class, config, fetch wrapper, retries
│   ├── resources/           # customers.ts, deposit-addresses.ts, deposits.ts, balances.ts, events.ts, webhook-endpoints.ts
│   ├── webhooks/verify.ts   # Standard Webhooks verification
│   ├── money.ts
│   ├── errors.ts
│   ├── api.ts               # `@centrava/sdk/api`: generated layer entry (P5-T14)
│   └── generated/           # generated client + types (do not edit; P5-T14)
├── scripts/generate-client.ts # runs @hey-api/openapi-ts; `--check` for CI
├── test/                    # unit tests with a mock fetch + contract tests against a local API
├── package.json             # "exports" for ESM + CJS + types, "sideEffects": false
└── README.md
```

Build with `tsup` (ESM + CJS + `.d.ts`). Published with **npm provenance** from GitHub Actions
(signed build attestation).

## 5. Later

Python SDK (only after customer demand), and a CLI (`centrava listen` to forward webhooks to
localhost, similar to `stripe listen`).
