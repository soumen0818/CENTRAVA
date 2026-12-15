# TypeScript SDK — `@centrava/sdk`

> **Status:** Proposed · **Phase:** 9 (types generated from Phase 5 onward) · **License:** Apache-2.0 (proposed)

## 1. Principles

- **Thin.** The API is the source of truth. The SDK adds types, ergonomics, retries and webhook
  verification, never business logic (spec §11.4).
- **Zero heavy dependencies.** Uses global `fetch` (Node ≥ 20, Bun, Deno, edge runtimes). No
  Stellar SDK dependency.
- **Typed from the contract.** Request/response types are generated from the committed
  `openapi.json` (`@hey-api/openapi-ts` or `openapi-typescript`). A thin handwritten client
  wraps them for a polished developer experience.
- **Server-side only.** Uses secret keys. It refuses to run in a browser unless
  `dangerouslyAllowBrowser: true` is set (common industry practice).
- Semantic versioning with Changesets. Each SDK release declares the API version it targets.

## 2. Usage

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
│   └── generated/           # openapi types (do not edit)
├── test/                    # unit tests with a mock fetch + contract tests against a local API
├── package.json             # "exports" for ESM + CJS + types, "sideEffects": false
└── README.md
```

Build with `tsup` (ESM + CJS + `.d.ts`). Published with **npm provenance** from GitHub Actions
(signed build attestation).

## 5. Later

Python SDK (only after customer demand), and a CLI (`centrava listen` to forward webhooks to
localhost, similar to `stripe listen`).
