# Example: a shop that takes Stellar deposits

A small Express app, written as a business would write it: only [`@centrava/sdk`](../../packages/sdk/README.md) and the
public API. Each user gets their own deposit address, and the page shows their balance as soon as they pay.

> **Testnet only.** Play money, no login, reachable only from your own computer. Copy the ideas, not the whole app,
> into a real product.

| File | What it shows |
|---|---|
| [`src/app.ts`](src/app.ts) | Creating a customer and an address, reading balances, verifying webhooks |
| [`src/store.ts`](src/store.ts) | Handling each event once, also after a crash |
| [`src/main.ts`](src/main.ts) | Checking the settings at the start |
| [`src/pages.ts`](src/pages.ts) | The HTML. Nothing about Centrava here |

## Run it

First finish steps 1 to 3 of the [quick start](../../apps/docs/content/docs/quick-start.mdx): Centrava runs on your
machine and has a vault.

### 1. Allow webhooks to your own computer

In the `.env` file of the repository's main folder, set `ALLOW_HTTP_WEBHOOKS=true`. Then stop `pnpm dev` and start it
again. Production refuses this setting.

### 2. Get three values from the dashboard

Under **Developers**:

- **API keys:** create a key with **Deposit integration**.
- **Destinations:** open your vault and copy its ID, `dst_…`.
- **Webhooks:** add the endpoint `http://127.0.0.1:3200/webhooks/centrava` and copy its secret, `whsec_…`.

Write them in the example's own settings file:

```bash
cp examples/merchant-node/.env.example examples/merchant-node/.env
```

### 3. Start the shop

```bash
pnpm example:merchant
```

Open http://127.0.0.1:3200, add a user, and choose **Get a deposit address**.

### 4. Pay

Use the address from the page in place of `W…`. This sends 2.5 XLM:

```bash
stellar keys generate shop-customer --network local --fund
stellar contract invoke --id "$(stellar contract id asset --asset native --network local)" \
  --source-account shop-customer --network local \
  -- transfer --from shop-customer --to W… --amount 25000000
```

The page changes by itself, usually within 10 seconds.

### 5. See a repeated webhook

In the dashboard, open the webhook endpoint, choose the delivery and press **Send again**. The shop's first page then
says "2 times, handled once", and the user still has one payment.

## The ideas to copy

1. **Your ID is the customer's `external_ref`.** If a sign-up stops halfway, try again: the SDK says that the customer
   exists, and you look them up. No names or emails are sent to Centrava.
2. **Verify the raw bytes.** The webhook route uses `express.raw`, before any JSON parsing.
3. **Save the event and do its work in one database transaction.** The event's ID is the primary key, so a repeat does
   nothing. If the work fails, nothing is saved, the answer is 500, and Centrava sends it again.
4. **Webhooks are news, the ledger is the truth.** The balance is read from Centrava, never added up from webhooks. A
   lost or late webhook cannot make it wrong.
5. **Amounts are text.** They are exact at any size; a JavaScript number is not.

## What a real shop adds

- A login, HTTPS, and its usual database.
- Slow work (emails, shipping) after the answer, in a queue: Centrava waits at most 10 seconds.
- After a long outage, a look at the [event log](../../docs/architecture/webhooks.md) for events whose deliveries were
  given up.

## If it does not work

| You see | Reason |
|---|---|
| `The shop did not start: …` | The message names the setting to fix |
| The dashboard refuses the webhook address | `ALLOW_HTTP_WEBHOOKS` is not `true`, or `pnpm dev` was not restarted |
| `Refused a webhook: no matching signature` | The secret in `.env` belongs to another endpoint |
| The balance changes but no webhook arrives | Look at the delivery in the dashboard: it shows the shop's answer |

`pnpm --filter @centrava/example-merchant-node test` runs the example's own tests. A browser test
([`merchant-example.spec.ts`](../../apps/web/e2e/merchant-example.spec.ts)) runs it against the whole system.

Licence: Apache-2.0, so you may copy it into your own product.
