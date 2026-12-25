# TypeScript SDK — `@centrava/sdk`

> **Status:** Built (P9-T01, version 0.1.0), not yet published to npm · **License:** Apache-2.0

## 1. Principles

- **Thin.** The API is the source of truth. The SDK adds types, ergonomics, retries and webhook
  verification, never business logic (spec §11.4).
- **Zero heavy dependencies.** No runtime dependencies at all: global `fetch`, and `node:crypto` for webhooks.
  Node.js 22.12 or newer (ADR-0019).
- **Typed from the contract.** A typed client is generated from the committed `openapi.json`
  with `@hey-api/openapi-ts` (done in P5-T14, see §1.1). A thin handwritten client (P9-T01)
  wraps it. A unit test fails when the API gains an operation that an API key may use and the
  client does not offer.
- **Server-side only.** The `Centrava` class uses secret keys. It refuses to run in a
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
- Query parameters are typed as on the wire here (`limit?: string`). The handwritten resources take
  numbers, dates and nested ranges.

## 2. Usage

The package's [README](../../packages/sdk/README.md) is the user guide: start, lists, money, webhooks,
errors and retries. This page records the design.

Resources: `account`, `assets`, `customers`, `depositAddresses`, `deposits`, `destinations`, `events`,
`exceptions`, `ledger`, `outflows`, `reconciliationRuns`, `webhookDeliveries`, `webhookEndpoints`.
Operations that only a signed-in person may use (members, API keys, the audit log, working on exceptions)
are left out.

## 3. Behaviour

| Topic | Behaviour |
|---|---|
| Base URL | required until a hosted API exists. `https://`, or `http://` to this machine; elsewhere only with `allowInsecureHttp`. Redirects are not followed |
| What is retried | network errors, timeouts, `408`, `429`, `5xx` and `409 idempotency_request_in_progress`; at most 2 retries (`maxRetries`) |
| Pauses | 0.5 s, doubling up to 8 s, with jitter. `Retry-After` is honoured; above 60 s the SDK gives up at once and the error carries `retryAfterSeconds` |
| Idempotency | every `POST` that accepts a key gets one (a UUID, or `idempotencyKey`), the **same** on each try |
| Calls that return a secret | creating a webhook endpoint and rotating its secret refuse a key (the server would have to store the answer), so they are repeated only after `429` |
| Timeout | 30 s for each attempt (`timeoutMs`) |
| Errors | subclasses of `ApiError` by status, with `code`, `requestId` and `problem`; `ConnectionError` and `TimeoutError` when there was no usable answer. Mistakes in the calling code are `TypeError` |
| Filters | `undefined`, `null`, an empty array or an invalid date is a `TypeError`. Dropping it silently would widen the answer to every customer |
| Lists | `await` gives a page with `nextPage()`; `for await` gives every record |
| Money | `formatAmount` and `parseAmount`: `bigint` and strings, never `Number`, never rounded |
| Request IDs | `lastResponse` on every answer: `status`, `requestId`, `idempotentReplayed`, `headers`. Not enumerable, so it does not appear in JSON |
| Secrets | the API key and webhook secrets never appear in errors, logs or `console.log(centrava)` |
| Telemetry | none |

`verifyWebhook` follows Standard Webhooks: several signatures and secrets, constant-time comparison,
5 minutes tolerance. A forged or old request is a `WebhookVerificationError` with a `reason`; a missing
secret or a parsed body is a `TypeError`, so that a broken receiver is not mistaken for an attack.

## 4. Layout, tests and release

```
packages/sdk/
├── src/
│   ├── index.ts        # `@centrava/sdk`
│   ├── client.ts       # the Centrava class and its options
│   ├── transport.ts    # attempts, retries, timeouts, idempotency keys
│   ├── pagination.ts, query.ts, errors.ts, events.ts, money.ts
│   ├── resources/      # one file per resource
│   ├── webhooks.ts     # `@centrava/sdk/webhooks`
│   ├── api.ts          # `@centrava/sdk/api`: the generated layer
│   └── generated/      # do not edit
├── test/fake-api.ts    # helper for the unit tests
└── scripts/            # generate-client.ts, check-package.sh and its smoke files
```

| Check | Where |
|---|---|
| Unit tests, including the Standard Webhooks reference vectors and random inputs against its library | `packages/sdk/src/*.test.ts` |
| Contract tests: the SDK against the real API and PostgreSQL, including lost answers | `apps/api/test/integration/sdk.test.ts` |
| Real deliveries from the worker, verified with the SDK | `apps/worker/test/integration/dispatch.test.ts` |
| The package as a customer installs it | `pnpm sdk:pack` (CI runs it; publishes nothing) |

The build is plain `tsc`, ES modules only (ADR-0019). `src/version.ts` and `package.json` carry the same
version; a test compares them. Publishing is a manual step for the founder, with npm provenance.

## 5. Later

Python SDK (only after customer demand), and a CLI (`centrava listen` to forward webhooks to
localhost, similar to `stripe listen`).
