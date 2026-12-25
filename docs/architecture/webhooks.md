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
  whose `event_types` match. A `webhook.ping` (test send) names its one endpoint and goes only
  there.
- **How fan-out works (P6-T04):** a trigger on `outbox_events` adds each event to
  `webhook_fanout_queue` in the event's own transaction (so no write path can forget it) and
  notifies the worker. The worker claims queued events with `FOR UPDATE SKIP LOCKED` (any number
  of worker instances share the queue), inserts one `pending` delivery per matching endpoint and
  deletes the queue rows, in one statement: either both happen or neither. The unique key
  (event_id, endpoint_id) makes a repeat harmless. Matching endpoints are `enabled`, in the
  event's organization and environment, subscribed to its type (empty list = all), and **created
  no later than the event**: an endpoint does not receive what happened before it existed, and
  events are not saved up for disabled endpoints. Polling (1 s) covers lost notifications. Metrics:
  `centrava_webhook_fanout_events_total`, `centrava_webhook_deliveries_created_total`,
  `centrava_webhook_fanout_failures_total`, `centrava_webhook_fanout_backlog_events`,
  `centrava_webhook_fanout_oldest_age_seconds` (alert `WebhookFanOutStuck`).
- **How dispatch works (P6-T05):** the worker keeps up to 20 attempts running. When a slot is
  free it **claims** due deliveries (`next_attempt_at` reached, endpoint `enabled`) by setting a
  60 s lease (`locked_until`); claims are taken one at a time (a transaction-scoped advisory lock),
  which keeps "at most 10 in flight per endpoint" exact across worker instances. The HTTP request
  runs outside any transaction. The attempt is then **recorded** in one transaction: the
  `webhook_attempts` row, the delivery's new status and schedule (lease cleared), and, when needed,
  the endpoint set to `auto_disabled` and an exception opened (announced as `exception.opened`). A
  worker that dies mid-send leaves the lease to expire and the delivery is sent again with the same
  attempt number; a worker whose lease ran out and whose attempt another worker already recorded
  changes nothing. So delivery is **at least once**: receivers deduplicate on `webhook-id`. The
  body is the event envelope of §3, byte for byte the object `GET /v1/events/{id}` returns; each
  attempt is signed with the current time and, during a rotation overlap, with both secrets.
  Deliveries of an endpoint that was deleted (archived) before they went out end as `failed`
  without an attempt. Metrics: `centrava_webhook_delivery_attempts_total{result}` (`succeeded`,
  `retrying`, `failed`, `dead`, `gone`), `centrava_webhook_delivery_attempt_duration_seconds`,
  `centrava_webhook_deliveries_in_flight`, `centrava_webhook_dispatch_claim_failures_total`,
  `centrava_webhook_delivery_record_failures_total`. Logs carry IDs, status and error code only,
  never the URL (it may hold tokens), a secret or a body.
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
| `reconciliation.completed` | run finished (`matched` / `discrepancy` / `incomplete` / `failed`) | ✅ |
| `exception.opened` | a new exception (any type) | ✅ |
| `exception.resolved` | exception resolved or dismissed | ✅ |
| `destination.status_changed` | indexer halted or resumed for a destination's network | Beta |
| `webhook.ping` | test sent from an endpoint (`POST /v1/webhook-endpoints/{id}/test`); delivered to that endpoint only, whatever its `event_types`; not in the event log | ✅ |

`reconciliation.completed` carries the run without its items, because a run can cover many
destinations and a payload is at most 64 KB. It is the object that `GET /v1/reconciliation-runs` lists,
built by the same function; get the run by its ID for the items. `incomplete` and `failed` mean that
nothing was compared; `status_reason` says why. Each discrepancy also has its `exception.opened`.

`exception.opened` and `exception.resolved` carry the Exception object of `GET /v1/exceptions/{id}`
(without the `expand[]=trail` expansion). The processor emits `exception.opened` in the
transaction that opens the exception; the API emits `exception.resolved` in the transaction that
resolves or dismisses it (P5-T11). Each event is stored once per exception (event key
`<type>:<exception id>`).

During a flood, a collective exception is announced once, not for every deposit it collects; each
deposit still sends its own `deposit.unmatched` (data-model §4.7). When Centrava stops reading a
network, or cannot process a payment, the affected organizations receive `exception.opened` with type
`indexer_gap`, `indexer_reset` or `posting_failed` (indexer-and-processing §7.2).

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
- **Implementation (P6-T01):** see §8 for the endpoint API. Secrets are sealed with
  `createSecretBox` (`@centrava/core/webhooks`): a fresh data key per secret, wrapped with a KEK
  derived from `WEBHOOK_SECRET_KEK`, and bound to the organization, environment and endpoint, so a
  ciphertext moved to another row does not open (security-architecture.md §3). The API's database
  role cannot read the ciphertexts; rotation copies current → previous inside the database
  (`rotate_webhook_endpoint_secret()`). The worker opens both while
  `previous_secret_expires_at` is in the future and signs with both.
- **Receiver verification** (documented, and implemented in `@centrava/sdk`): recompute over the
  **raw** body bytes, compare in constant time, reject if `|now − timestamp| > 5 min`, and
  deduplicate on `webhook-id`.
- **Implementation (P6-T02):** `@centrava/core/webhooks` generates and parses secrets, signs
  (`signWebhook`, `webhookHeaders`) and verifies (`verifyWebhook`). The API uses it for endpoint
  secrets and the worker for deliveries. It matches the reference library's known-answer vectors
  and agrees with `standardwebhooks` (tests only) both ways on random inputs. Verification reads
  only `v1` entries, looks at no more than 10, refuses a repeated header, and compares every
  signature in constant time. The SDK has its own verifier (P9-T01; it may not
  import core): it passes the same vectors, and the worker's tests check real deliveries with it.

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

How each result is recorded (P6-T05):

| Result | Delivery | Attempt `error_code` |
|---|---|---|
| `2xx` | `succeeded` | — |
| `408`, `429`, `5xx` | `failed_retrying`, then `dead` after attempt 8 | — (status kept) |
| other `4xx`, `3xx` | `failed` | — (status kept) |
| `410` | `failed`; endpoint `auto_disabled`; exception `webhook_endpoint_disabled` (warning, one open per endpoint) | — |
| deadline passed | retried | `timeout` |
| connection refused or reset | retried | `connection` |
| TLS failure | retried | `tls` |
| URL refused by §6 (say DNS now gives a private address) | retried (DNS may change back) | `ssrf_blocked`, `dns`, `timeout` |
| secret cannot be decrypted (wrong `WEBHOOK_SECRET_KEK`) | retried; nothing sent | `secret_unavailable` |

A dead delivery opens `webhook_dead_letter` (warning; one open exception per endpoint, later dead
letters update its details). Exception details hold the endpoint, delivery and event IDs, the
URL's **host only**, the attempt count and the last status or error. An auto-disabled endpoint's
other deliveries wait, unsent, until someone enables it again (`PATCH … status: enabled`). The
**Auto-disable sweep (P6-T07).** An hourly job disables an `enabled` endpoint whose attempts have
all failed since a first failure at least 5 days ago (no `2xx` since), while it is still being tried
(an attempt in the last day). It opens `webhook_endpoint_disabled` (details: `reason:
"failing_for_days"`, `failing_since`, the failed attempt count, the host), announced as
`exception.opened`. Its deliveries are kept and resume once someone enables it again.

Manual actions (permission `webhooks:write`): retry one delivery, retry all failed deliveries for
an endpoint in a time range, and send a test event (`ping`).

**Delivery log and manual retry (P6-T06).** `GET /v1/webhook-deliveries` lists deliveries (filters
`endpoint`, `event`, `status`, `created[gte|lt]`; test pings included) and `GET …/{id}` adds every
attempt (`webhooks:read`). A retry adds an attempt to the same delivery, so the event and its
`webhook-id` never change; the worker picks it up within about a second.

| Delivery status | `POST /v1/webhook-deliveries/{id}/retry` |
|---|---|
| `failed`, `dead`, `succeeded` | back to `pending`, due now; gets **one** attempt. A retryable failure ends it `failed` again (no automatic schedule, no new dead letter); `410` still disables the endpoint |
| `failed_retrying` | sent now instead of at `next_attempt_at`; keeps its automatic retries |
| `pending` | already queued: returned unchanged, not audited |

`POST /v1/webhook-endpoints/{id}/retry-deliveries` with `created.gte` (and optional `created.lt`,
default now; optional `status`: `failed`, `dead`, default both) queues the endpoint's matching
deliveries the same way, oldest first, at most 1,000 per call (`has_more` says to call again). Both
need an enabled endpoint (`409 webhook_endpoint_disabled` / `webhook_endpoint_archived`). How the
worker knows a retry is manual: the worker never records an attempt as `pending`, so "pending with
at least one attempt" can only come from a manual retry. Audit action `webhook_delivery.manual_retry`:
one entry per retried delivery (target the delivery; metadata endpoint, event, previous status), or
one per bulk call that queued something (target the endpoint; metadata the range, statuses and
count).

Deleting an endpoint sets its status to `archived` instead of removing the row: its deliveries
and attempts stay in the delivery log, and no new deliveries are created for it. An archived
endpoint cannot be re-enabled; create a new one instead.

**Tested end to end (P6-T08).** On a real local Stellar network, the built indexer and worker run
as separate processes: customer payments to W addresses, an unmatched payment and a vault
withdrawal each reach a test HTTP server as a signed webhook, verified by the Standard Webhooks
reference library (`standardwebhooks`), once per event (CI job "Chain integration (local
network)").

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

## 8. Managing endpoints (P6-T01)

`/v1/webhook-endpoints`, permissions `webhooks:read` and `webhooks:write` (owners, admins,
developers, and API keys that hold them).

| Action | Behaviour |
|---|---|
| Create | `url`, optional `description` and `event_types` (empty = every type, including future ones). Returns the endpoint with its `secret`, once. No `Idempotency-Key` support: a stored response would keep the secret. |
| URL check | The §6 rules, at creation and when the URL changes; refused with `422 webhook_url_not_allowed` and a detail naming the rule. The URL is stored in its normalised form (the one that was checked). With `ALLOW_HTTP_WEBHOOKS=true` (testnet endpoints only, refused in production), http, any port and private addresses are allowed for a receiver on a developer's machine (use `http://127.0.0.1:…`, not `localhost`). |
| Limit | 16 endpoints that are not archived, per organization and environment (`409 webhook_endpoint_limit_reached`). |
| Update | `url`, `description`, `event_types`, `status` (`enabled` / `disabled`; enabling an `auto_disabled` endpoint resumes it). Audited with what changed. |
| Delete | Archives (final; `409 webhook_endpoint_archived` for any later change). The delivery log is kept. A previous secret still in its overlap is dropped at once. Repeating the call returns the endpoint. |
| Rotate | `overlap_hours` 0–24, default 24. Returns the new secret once. `0` retires the old secret immediately (for a leaked secret). Rotating during an overlap retires the oldest secret: never more than two are valid. |
| Test | `202` with a `webhook.ping` event (`data.object` is the endpoint, never its secret). The event names its endpoint (`outbox_events.endpoint_id`), so fan-out (P6-T04) delivers it there only; enabled endpoints only (`409 webhook_endpoint_disabled`). It is not listed in `GET /v1/events`. |

Audit actions: `webhook_endpoint.created`, `.updated`, `.deleted`, `.secret_rotated`, and
`webhook_delivery.manual_retry` (above); metadata
never holds a secret. The test send is not audited.
