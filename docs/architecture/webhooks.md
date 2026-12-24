# Webhooks

> **Status:** Proposed · **Related:** ADR-0008 (outbox), ADR-0010 (Standard Webhooks)
> **Implements:** FR-DEV-3..6

## 1. Model

```
domain change (TX2 or API) ──same transaction──▶ outbox_events (evt_…, immutable)
                                                       │ fan-out (worker)
                                                       ▼
                                   webhook_deliveries (one per subscribed endpoint)
                                                       │ attempts
                                                       ▼
                                   webhook_attempts (one per HTTP try)
```

- An **event** is created exactly once, in the same transaction as the change it describes.
- The worker fans out each event to every **enabled** endpoint in the same org and environment
  whose `event_types` match.
- Retries create new **attempts**, never new events. The `webhook-id` header is always the event
  ID (spec §11.3).
- The **event log** (`GET /v1/events`) exposes the same objects, so integrators can catch up by
  polling, even with no webhook configured.

## 2. Event catalogue

| Type | When | MVP |
|---|---|---|
| `deposit.credited` | attributed deposit posted to a customer | ✅ |
| `deposit.unmatched` | inbound transfer posted to suspense | ✅ |
| `deposit.attributed` | unmatched deposit manually attributed (suspense → customer) | Beta |
| `outflow.detected` | outbound transfer from a destination | ✅ |
| `outflow.classified` | outflow classified by the business | Beta |
| `reconciliation.completed` | run finished (`matched` / `discrepancy` / `incomplete`) | ✅ |
| `exception.opened` | a new exception (any type) | ✅ |
| `exception.resolved` | exception resolved or dismissed | ✅ |
| `destination.status_changed` | indexer halted or resumed for a destination's network | Beta |

`exception.opened` and `exception.resolved` carry the Exception object of `GET /v1/exceptions/{id}`
(without the `expand[]=trail` expansion). The processor emits `exception.opened` in the
transaction that opens the exception; the API emits `exception.resolved` in the transaction that
resolves or dismisses it (P5-T11). Each event is stored once per exception (event key
`<type>:<exception id>`).

Not emitted: `deposit.observed` and `deposit.confirmed`. On Stellar these are simultaneous with
processing and would add noise (spec-review A5). They can be added for chains with
probabilistic finality.

## 3. Payload envelope

```json
{
  "id": "evt_01jfz6c3kq8w0p6m3m9g7r2x4b",
  "object": "event",
  "type": "deposit.credited",
  "api_version": "2026-12-15",
  "created_at": "2026-12-15T10:21:07.412Z",
  "environment": "testnet",
  "data": {
    "object": {
      "id": "dep_01jfz6c2…",
      "object": "deposit",
      "environment": "testnet",
      "status": "credited",
      "customer": "cus_01jf…",
      "destination": "dst_01jf…",
      "deposit_address": "addr_01jf…",
      "asset": { "id": "ast_…", "symbol": "USDC", "contract_id": "C…", "decimals": 7 },
      "amount": "1250000000",
      "amount_formatted": "125",
      "network": "stellar:testnet",
      "transaction_hash": "3f9a…",
      "operation_index": 0,
      "event_index": 1,
      "ledger": 1234567,
      "ledger_closed_at": "2026-12-15T10:21:05.118Z",
      "from": "GABC…",
      "to": "CDLZ…",
      "routing_kind": "u64",
      "routing_value": "8371926450012345678",
      "attribution_status": "attributed",
      "unmatched_reason": null,
      "reconciliation_status": "unreconciled",
      "journal_entry": "je_01jf…",
      "created_at": "2026-12-15T10:21:07.398Z"
    }
  }
}
```

- `data.object` is a **snapshot** at event time, using the same schema as the API resource of
  the same `api_version` (`Deposit`, `Outflow` in the OpenAPI document; an integration test
  compares each `deposit.*` and `outflow.detected` payload with `GET /v1/deposits/{id}` and
  `GET /v1/outflows/{id}` field by field). Expandable fields (`customer`, `journal_entry`) are
  always IDs here, and `evidence` is left out. Integrators SHOULD still re-fetch (`GET /v1/deposits/{id}`) before
  irreversible actions (spec §6.3).
- Amounts and routing IDs are **strings**.
- Payload ≤ 64 KB.

## 4. Signing: Standard Webhooks

We follow the open [Standard Webhooks](https://www.standardwebhooks.com/) specification.

| Header | Value |
|---|---|
| `webhook-id` | event ID (`evt_…`), the idempotency key for the receiver |
| `webhook-timestamp` | Unix seconds at signing time (each attempt is re-signed) |
| `webhook-signature` | space-separated list of `v1,<base64(HMAC-SHA256(secret, "{id}.{timestamp}.{raw_body}"))>` |
| `content-type` | `application/json` |
| `user-agent` | `Centrava-Webhooks/1.0 (+https://<docs-domain>/webhooks)` |

- Secret format: `whsec_<base64(32 random bytes)>`. Shown once at creation and rotation. Stored
  **encrypted** (AES-256-GCM, envelope key from KMS/env), not hashed, because we need it to sign.
- **Rotation:** a new secret becomes primary. The previous one stays valid for up to 24 h
  (configurable). During overlap, both signatures are sent in `webhook-signature`.
- **Receiver verification** (documented, and implemented in `@centrava/sdk`): recompute over the
  **raw** body bytes, compare in constant time, reject if `|now − timestamp| > 5 min`, and
  deduplicate on `webhook-id`.
- **Implementation (P6-T02):** `@centrava/core/webhooks` generates and parses secrets, signs
  (`signWebhook`, `webhookHeaders`) and verifies (`verifyWebhook`). The API uses it for endpoint
  secrets and the worker for deliveries. It matches the reference library's known-answer vectors
  and agrees with `standardwebhooks` (tests only) both ways on random inputs. Verification reads
  only `v1` entries, looks at no more than 10, refuses a repeated header, and compares every
  signature in constant time. The SDK's verifier (P9-T01) must pass the same vectors.

## 5. Delivery policy

| Setting | Value |
|---|---|
| Success | any `2xx` within the timeout |
| Timeout | 10 s total (connect + response) |
| Redirects | not followed (treated as failure) |
| Response body | first 2 KB stored for the delivery log |
| Retry on | network errors, timeouts, `408`, `429`, `5xx` |
| Do not retry | other `4xx` → `failed`, still manually retryable |
| `410 Gone` | endpoint auto-disabled + `exception.opened` |
| Schedule (after the first attempt) | 5 s, 5 min, 30 min, 2 h, 5 h, 10 h, 10 h (≈ 27.5 h total), each with ±20 % jitter |
| After the last attempt | `dead`, exception `webhook_dead_letter` |
| Auto-disable | endpoint with 100 % failures for 5 consecutive days → `auto_disabled`, admins notified |
| Ordering | **not guaranteed**. Receivers order by the object's `ledger` / `created_at`, never by arrival. |
| Concurrency | up to 10 in-flight deliveries per endpoint |

Manual actions (permission `webhooks:write`): retry one delivery, retry all failed deliveries for
an endpoint in a time range, and send a test event (`ping`).

Deleting an endpoint sets its status to `archived` instead of removing the row: its deliveries
and attempts stay in the delivery log, and no new deliveries are created for it. An archived
endpoint cannot be re-enabled; create a new one instead.

## 6. SSRF protection (mandatory)

User-supplied URLs let an attacker try to make *our* servers call internal services. Controls:

1. Allow only `https://` (`http://` allowed only in testnet when `ALLOW_HTTP_WEBHOOKS=true` for
   local development).
2. Resolve DNS **ourselves**, then reject private, loopback, link-local, CGNAT, multicast,
   unique-local IPv6 and cloud-metadata ranges (`10/8`, `172.16/12`, `192.168/16`, `127/8`,
   `169.254/16`, `100.64/10`, `::1`, `fc00::/7`, `fe80::/10`, …).
3. **Connect to the IP we validated** (pin it), to defeat DNS rebinding.
4. Re-validate on every attempt. Block ports other than 443 and 8443 by default.
5. No redirects, capped response size, timeouts.
6. Validate the URL at endpoint creation too, for fast feedback, but always enforce at send time.

Implemented in `apps/worker/src/webhooks/http/safe-fetch.ts`, with a dedicated test suite of
bypass attempts: decimal and octal IPs, IPv6-mapped IPv4, DNS rebinding, redirects.

How it is built (P6-T03):

- The rules live in `@centrava/core/webhooks` (`checkWebhookTarget`), so the API applies the
  same ones when an endpoint is created and the worker before every attempt.
- Beyond the list above: no credentials in the URL; single-label names (resolved through search
  domains) and internal-only names (`localhost`, `.local`, `.internal`, `.home.arpa`) are refused.
  If **any** DNS answer is not public, the URL is refused (a mix of public and private answers is
  a rebinding trick). IPv6 is allowed only inside global unicast `2000::/3`, minus Teredo, 6to4 and
  documentation ranges. Those embed or stand for IPv4 addresses, so NAT64, mapped and compatible
  addresses are refused too.
- Spellings such as `2130706433`, `0177.0.0.1`, `0x7f.1` and `[::ffff:127.0.0.1]` are normalised
  by the WHATWG URL parser before the checks.
- The socket's DNS lookup is replaced by one that answers with the checked address only. TLS still
  checks the certificate against the URL's hostname. Each request gets a fresh agent, so no pooled
  connection is reused for another target.
- One deadline (10 s) covers DNS, connect, TLS, sending and reading. At most 2 KB of the body is
  read, then the connection is closed. Response headers are capped at 16 KB.

## 7. Receiver best practices (published in docs)

- Verify the signature with the raw body before parsing JSON.
- Respond `2xx` fast, then process asynchronously.
- Make processing idempotent on `webhook-id` (store processed IDs).
- Re-fetch the object from the API before irreversible actions.
- Do not rely on ordering.
