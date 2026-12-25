# @centrava/sdk

The TypeScript client for [Centrava](https://github.com/soumen0818/CENTRAVA): deposit attribution,
a double-entry ledger and reconciliation for Stellar. For your server, with full types and no
dependencies.

> **Early development, testnet only.** Not production-ready or audited. Until version 1.0 a minor
> version may contain breaking changes. The package is not on npm yet, and there is no hosted API:
> run Centrava yourself ([local development](https://github.com/soumen0818/CENTRAVA/blob/main/docs/engineering/local-development.md)).

Needs Node.js 22.12 or newer. ES modules; `require()` works too.

## Start

```ts
import { Centrava } from "@centrava/sdk";

const centrava = new Centrava({
  apiKey: process.env.CENTRAVA_API_KEY!, // ck_test_…, from the dashboard
  baseUrl: "http://localhost:4000",
});

const customer = await centrava.customers.create({ external_ref: "user_8842" });
const address = await centrava.depositAddresses.create({ customer: customer.id, destination: "dst_…" });
console.log(address.address); // W…: show this to your customer
await centrava.depositAddresses.sendTest(address.id); // testnet only: pays it 1 test XLM

for await (const deposit of centrava.deposits.list({ customer: customer.id, status: "credited" })) {
  console.log(deposit.amount_formatted, deposit.asset.symbol);
}
```

Keep the API key on your server. The SDK refuses to run in a browser, where every visitor could read it.

## Lists

`await` gives one page; `for await` gives every record and loads pages as needed.

```ts
const page = await centrava.deposits.list({ limit: 50, created: { gte: new Date("2026-12-01") } });
page.data; // Deposit[]
const next = page.has_more ? await page.nextPage() : null;
```

A filter that is `undefined` is an error, not "no filter": a missing customer ID must never return
everyone's deposits.

## Money

Amounts are strings of whole units, exact at any size. Calculate with `BigInt`, never `Number`.

```ts
import { formatAmount, parseAmount } from "@centrava/sdk";

formatAmount("1250000000", 7); // "125"
parseAmount("12.5", 7); // "125000000"
parseAmount("0.00000001", 7); // throws: it never rounds
```

## Webhooks

```ts
import { verifyWebhook, WebhookVerificationError } from "@centrava/sdk/webhooks";

// The signature covers the raw bytes, so this route must not parse the JSON first.
app.post("/webhooks/centrava", express.raw({ type: "application/json" }), async (req, res) => {
  let event;
  try {
    event = verifyWebhook({ payload: req.body, headers: req.headers, secret: process.env.CENTRAVA_WEBHOOK_SECRET! });
  } catch (error) {
    if (!(error instanceof WebhookVerificationError)) throw error; // a mistake in this code
    return res.sendStatus(400);
  }
  await saveOnce(event.id, event); // the same event can arrive twice: store it under its ID
  res.sendStatus(204);
});
```

Answer within 10 seconds, after the event is saved and before slow work. While you change secrets, pass both:
`secret: [newSecret, oldSecret]`. Webhooks follow the [Standard Webhooks](https://www.standardwebhooks.com)
specification.

## Errors

```ts
import { ConflictError } from "@centrava/sdk";

try {
  await centrava.customers.create({ external_ref: "user_8842" });
} catch (error) {
  if (!(error instanceof ConflictError) || error.code !== "external_ref_taken") throw error;
  // this customer already exists
}
```

| Class | When |
|---|---|
| `InvalidRequestError` | 400, 422: `problem.errors` names the fields |
| `AuthenticationError` | 401: the key is wrong, revoked or expired |
| `PermissionError` | 403: the key lacks a permission |
| `NotFoundError` | 404 |
| `ConflictError` | 409: does not fit the current state |
| `RateLimitError` | 429, after the retries |
| `ApiError` | the parent of all the above, and any other status |
| `ConnectionError`, `TimeoutError` | no answer; the server may still have done the work |

All extend `CentravaError`. Branch on `code`, not on the message. Quote `requestId` when you report a
problem; on success it is in `result.lastResponse.requestId`.

## Retries

Failed requests are tried again up to twice (`maxRetries`), with growing pauses, after network errors,
timeouts (30 seconds, `timeoutMs`), 408, 429 and 5xx. Each `create` carries an idempotency key, the same one
on every try, so a lost answer never does the work twice (one exception below).

To be safe across a crash of your own process as well, pass a key that you have stored:

```ts
await centrava.depositAddresses.create(body, { idempotencyKey: `signup-${user.id}` });
```

Two calls return a secret that is shown only once: `webhookEndpoints.create` and `rotateSecret`. They are
repeated only after 429. If the answer is lost, look at the list of endpoints before trying again.

## More

- [API reference (draft)](https://github.com/soumen0818/CENTRAVA/blob/main/docs/api/api-reference-draft.md) and
  [webhooks](https://github.com/soumen0818/CENTRAVA/blob/main/docs/architecture/webhooks.md)
- `@centrava/sdk/api`: the generated functions underneath, one per endpoint
  ([how to use them](https://github.com/soumen0818/CENTRAVA/blob/main/docs/api/sdk.md#11-generated-layer-centravasdkapi-p5-t14))
- Developing the SDK itself: [design](https://github.com/soumen0818/CENTRAVA/blob/main/docs/api/sdk.md)

Licence: Apache-2.0. Third-party code: see `THIRD_PARTY_NOTICES.md`.
