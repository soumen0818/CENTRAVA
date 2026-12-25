# API Reference — Draft (pre-OpenAPI)

> **Status:** Draft. The OpenAPI 3.1 document generated from `packages/schemas` becomes the
> authoritative reference in Phase 5. This draft fixes resource shapes early so web, SDK and docs
> work can proceed in parallel.
> Conventions: [`api-guidelines.md`](api-guidelines.md).

## Endpoint summary

| Method | Path | Permission | MVP | Notes |
|---|---|---|---|---|
| `GET` | `/v1/organization` | `org:read` | ✅ | current org + environment (spec's `/v1/businesses/me`) |
| `PATCH` | `/v1/organization` | `org:write` | ✅ | `name`, `require_two_factor` (fresh sign-in, and only with 2FA on yourself); audited |
| `GET` | `/v1/members` · `/{id}` | `members:read` | ✅ | name, email, role, 2FA state; filter `role` |
| `PATCH` | `/v1/members/{id}` | `members:write` | ✅ | role; fresh sign-in; owners only for the owner role; last owner kept (`409 last_owner`) |
| `DELETE` | `/v1/members/{id}` | `members:write` | ✅ | remove or leave; fresh sign-in; returns the member as it was |
| `POST` | `/v1/invitations` | `members:write` | ✅ | email + role; fresh sign-in; emails a link; 7 days; one pending per address, 50 open max |
| `GET` | `/v1/invitations` | `members:read` | ✅ | filter `status` (`pending`, `accepted`, `rejected`, `canceled`, `expired`) |
| `POST` | `/v1/invitations/{id}/cancel` | `members:write` | ✅ | pending (or expired) only; repeat returns it |
| `GET` | `/v1/assets` | `org:read` | ✅ | catalogue for the environment's network (no separate `assets:read`: the catalogue is public, and every key preset holds `org:read`) |
| `POST` | `/v1/destinations` | `destinations:write` | ✅ | register vault `C…` (Beta: `G…`); on-chain check; `watch_from_ledger` |
| `GET` | `/v1/destinations` | `destinations:read` | ✅ | |
| `GET` | `/v1/destinations/{id}` | `destinations:read` | ✅ | |
| `PATCH` | `/v1/destinations/{id}` | `destinations:write` | ✅ | label, status (archiving is final) |
| `PUT` | `/v1/destinations/{id}/assets/{asset}` | `destinations:write` | ✅ | allow-list add (verified assets of the same network) |
| `DELETE` | `/v1/destinations/{id}/assets/{asset}` | `destinations:write` | ✅ | allow-list remove (sets `enabled = false`) |
| `POST` | `/v1/customers` | `customers:write` | ✅ | |
| `GET` | `/v1/customers` | `customers:read` | ✅ | filter `external_ref` |
| `GET` | `/v1/customers/{id}` | `customers:read` | ✅ | |
| `PATCH` | `/v1/customers/{id}` | `customers:write` | ✅ | display name, metadata (replaced whole), status; `external_ref` never changes |
| `GET` | `/v1/customers/{id}/balances` | `balances:read` | ✅ | per asset; `as_of_ledger` |
| `POST` | `/v1/deposit-addresses` | `deposit_addresses:write` | ✅ | **Idempotency-Key required**; get-or-create per (customer, destination, strategy) |
| `GET` | `/v1/deposit-addresses` | `deposit_addresses:read` | ✅ | filters `customer`, `destination` |
| `GET` | `/v1/deposit-addresses/{id}` | `deposit_addresses:read` | ✅ | |
| `POST` | `/v1/deposit-addresses/{id}/disable` | `deposit_addresses:write` | S | final; audited; built in P5-T09 |
| `POST` | `/v1/deposit-addresses/{id}/test-deposit` | `deposit_addresses:write` | S | testnet only: pays 1 test XLM to the address from a throwaway account (ADR-0021); `201` with the transaction; one at a time per organization; no `Idempotency-Key` |
| `GET` | `/v1/deposits` | `deposits:read` | ✅ | filters: `status`, `customer`, `deposit_address`, `destination`, `asset`, `exception`, `transaction_hash`, `created[gte\|lt]`, `ledger[gte\|lt]`; `expand[]` |
| `GET` | `/v1/deposits/{id}` | `deposits:read` | ✅ | `expand[]=customer` (+`customers:read`), `journal_entry` (+`ledger:read`), `evidence` |
| `GET` | `/v1/deposit-totals` | `deposits:read` | ✅ | number and exact sum per asset and status; `created[gte]` required, `created[lt]`, `destination`; `interval=hour\|day` splits them by UTC hour or day (at most 32 or 367 days), for charts |
| `POST` | `/v1/deposits/{id}/attribute` | `deposits:attribute` | Beta | manual attribution; reason required |
| `GET` | `/v1/outflows` · `/v1/outflows/{id}` | `outflows:read` | ✅ | filters: `destination`, `asset`, `kind`, `classification_status`, `transaction_hash`, ranges; `expand[]=journal_entry,evidence` |
| `POST` | `/v1/outflows/{id}/classify` | `outflows:write` | Beta | |
| `GET` | `/v1/balances` | `balances:read` | ✅ | per destination + asset: holdings, suspense, unclassified outflow; filters `destination`, `asset`, `as_of_ledger` |
| `GET` | `/v1/ledger/entries` · `/v1/ledger/entries/{id}` | `ledger:read` | ✅ | journal entries with postings; filters `type`, `deposit`, `outflow`, ranges |
| `POST` | `/v1/reconciliation-runs` | `reconciliation:run` | ✅ | `destinations`, `assets` (at most 100 each; `{}` = everything); at most 5 in progress per environment (`409 reconciliation_limit_reached`); audited |
| `GET` | `/v1/reconciliation-runs` · `/{id}` | `reconciliation:read` | ✅ | filters `status` (repeatable), `started[gte\|lt]`; items and asset checks inline on `/{id}` |
| `GET` | `/v1/exceptions` · `/{id}` | `exceptions:read` | ✅ | filters `status` (repeatable), `type`, `severity`, `deposit`, `outflow`, `opened[gte\|lt]`; `expand[]=trail`. `deposit` also finds the collective exception that took it in a flood |
| `PATCH` | `/v1/exceptions/{id}` | `exceptions:write` | ✅ | `status` and/or `note`; a note is required to resolve or dismiss; closed is final (`409 exception_closed`), notes still allowed; status changes audited |
| `GET` | `/v1/events` · `/{id}` | `events:read` | ✅ | event log (what webhooks send, kept for polling and gap-filling); filters `type` (repeatable), `created[gte\|lt]` |
| `POST` | `/v1/webhook-endpoints` | `webhooks:write` | ✅ | returns secret once (stored encrypted, never readable again); URL checked against the SSRF rules (`422 webhook_url_not_allowed`); at most 16 non-archived endpoints per environment (`409 webhook_endpoint_limit_reached`); no `Idempotency-Key` (the response holds the secret) |
| `GET` | `/v1/webhook-endpoints` · `/{id}` | `webhooks:read` | ✅ | archived ones included; never the secret |
| `PATCH` · `DELETE` | `/v1/webhook-endpoints/{id}` | `webhooks:write` | ✅ | PATCH: `url`, `description`, `event_types`, `status` (`enabled`/`disabled`); DELETE archives (final, `409 webhook_endpoint_archived` afterwards), repeating it returns the endpoint |
| `POST` | `/v1/webhook-endpoints/{id}/rotate-secret` | `webhooks:write` | ✅ | new secret returned once; `overlap_hours` 0–24 (default 24): the previous secret signs too until then, so deliveries carry two signatures |
| `POST` | `/v1/webhook-endpoints/{id}/test` | `webhooks:write` | ✅ | `202`: queues a `webhook.ping` event for this endpoint only (not in the event log); `409 webhook_endpoint_disabled` unless enabled |
| `GET` | `/v1/webhook-deliveries` · `/{id}` | `webhooks:read` | ✅ | filters `endpoint`, `event`, `deposit`, `outflow`, `status` (repeatable), `created[gte\|lt]`; attempts inline on `/{id}` |
| `POST` | `/v1/webhook-deliveries/{id}/retry` | `webhooks:write` | ✅ | one more attempt for `failed`/`dead`/`succeeded` (no automatic retries after it); `failed_retrying` sent now; `pending` unchanged; enabled endpoints only; audited |
| `POST` | `/v1/webhook-endpoints/{id}/retry-deliveries` | `webhooks:write` | ✅ | bulk: the endpoint's `failed`/`dead` deliveries with `created.gte` ≤ created < `created.lt` (default now), oldest first, ≤ 1,000 per call (`has_more`); audited once per call |
| `POST` | `/v1/api-keys` | `api_keys:write` | ✅ | **dashboard session only**; returns secret once |
| `GET` | `/v1/api-keys` | `api_keys:read` | ✅ | metadata only |
| `POST` | `/v1/api-keys/{id}/revoke` | `api_keys:write` | ✅ | session only |
| `GET` | `/v1/audit-logs` | `audit:read` | ✅ | session only (no API key can hold `audit:read`); filters `action` (repeatable), `actor` (`usr_…`/`key_…`), `created[gte\|lt]`; this environment's entries plus organization-wide ones |
| `GET` | `/v1/indexer/status` | `indexer:read` | ✅ | the environment's network: status, halt reason, lag in ledgers (platform-level, read-only; resuming a stream is the operator command `pnpm db:resume-stream`) |
| `POST` | `/v1/indexer/replays` | `indexer:replay` | S | platform operators (MVP) |

Sign-up, sign-in, sessions, 2FA, creating an organization, and the invitee's side of an
invitation (`list-user-invitations`, `get-invitation`, `accept-invitation`, `reject-invitation`)
are served by Better Auth under `/v1/auth/*`, and documented separately. Members, invitations and
organization settings are managed through the endpoints above. Spec's `/v1/withdrawals` is **removed** (non-custodial, ADR-0003). Beta
adds `/v1/payouts` for *recording* business-executed payouts.

## Resource shapes

### Customer
```json
{
  "id": "cus_01jf…", "object": "customer", "environment": "testnet",
  "external_ref": "user_8842", "display_name": null,
  "metadata": { "tier": "gold" }, "status": "active",
  "created_at": "…", "updated_at": "…"
}
```

### Destination
```json
{
  "id": "dst_01jf…", "object": "destination", "environment": "testnet",
  "network": "stellar:testnet", "kind": "vault_contract",
  "address": "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
  "label": "Main USDC vault", "status": "active",
  "watch_from_ledger": 1843210,
  "allowed_assets": [ { "id": "ast_…", "symbol": "USDC", "contract_id": "C…", "decimals": 7 } ],
  "created_at": "…"
}
```

### Deposit address
```json
{
  "id": "addr_01jf…", "object": "deposit_address", "environment": "testnet",
  "customer": "cus_01jf…", "destination": "dst_01jf…",
  "network": "stellar:testnet",
  "strategy": "stellar.muxed_contract",
  "address": "WAAAA…",
  "memo": null,
  "routing_id": "8371926450012345678",
  "status": "active",
  "instructions": {
    "summary": "Send a supported asset to this muxed contract address using a wallet that supports Soroban token transfers.",
    "supports_classic_payments": false
  },
  "created_at": "…", "disabled_at": null
}
```
`memo` is `{ "type": "id", "value": "…" }` for the memo strategy (Beta), else null.
Request: `POST /v1/deposit-addresses` `{ "customer": "cus_…", "destination": "dst_…", "strategy": "stellar.muxed_contract" }`.
`strategy` defaults to the MVP strategy for the destination's kind (`stellar.muxed_contract` on a
vault); Beta strategies answer `422 routing_strategy_unsupported`. Returns `201` when created and
`200` when an active one already exists; a retry with the same `Idempotency-Key` repeats the
original status. Refusals: archived customer (`409 customer_archived`), paused destination
(`409 destination_paused`), archived destination (`409 destination_archived`).

### Deposit
```json
{
  "id": "dep_01jf…", "object": "deposit", "environment": "testnet",
  "status": "credited",
  "attribution_status": "attributed", "unmatched_reason": null,
  "reconciliation_status": "unreconciled",
  "customer": "cus_01jf…", "deposit_address": "addr_01jf…", "destination": "dst_01jf…",
  "asset": { "id": "ast_…", "symbol": "USDC", "contract_id": "C…", "decimals": 7 },
  "amount": "1250000000", "amount_formatted": "125",
  "network": "stellar:testnet",
  "transaction_hash": "3f9a…", "operation_index": 0, "event_index": 1, "ledger": 1234567,
  "ledger_closed_at": "…",
  "from": "GABC…", "to": "CDLZ…",
  "routing_kind": "u64", "routing_value": "8371926450012345678",
  "journal_entry": "je_01jf…",
  "created_at": "…"
}
```
`status` ∈ `credited | unmatched | failed` (derived, see indexer-and-processing §4.2). The same
object is the `data.object` of `deposit.*` webhooks. Expansions replace an ID with the object:
`customer` (needs `customers:read`), `journal_entry` (needs `ledger:read`); `expand[]=evidence` adds
`"evidence": { "chain_event": { "id": "cev_…", "event_id", "contract_id", "type", "topics_xdr",
"value_xdr", "decoder_version" }, "explorer_url": "https://stellar.expert/explorer/testnet/tx/…" }`
(`explorer_url` is null on a local network).

### Outflow
```json
{
  "id": "out_01jf…", "object": "outflow", "environment": "testnet",
  "kind": "transfer", "destination": "dst_01jf…", "internal_transfer_to": null,
  "classification_status": "unclassified",
  "asset": { … }, "amount": "300000000", "amount_formatted": "30",
  "network": "stellar:testnet", "transaction_hash": "…", "operation_index": 0, "event_index": 0,
  "ledger": 1234590, "ledger_closed_at": "…",
  "from": "CDLZ…", "to": "GXYZ…",
  "reconciliation_status": "unreconciled", "journal_entry": "je_…", "created_at": "…"
}
```
`kind` ∈ `transfer | burn | clawback` (`to` is null for the last two). `internal_transfer_to` is
set when the tokens went to another destination of the same organization. The same object is the
`data.object` of `outflow.detected`.

### Journal entry
```json
{
  "id": "je_01jf…", "object": "journal_entry", "environment": "testnet",
  "type": "deposit_credit", "source": { "type": "deposit", "id": "dep_01jf…" },
  "ledger": 1234567, "actor": { "type": "system", "id": null }, "reason": null, "reverses": null,
  "postings": [
    { "account": { "id": "acct_…", "type": "vault_holdings", "destination": "dst_…", "customer": null },
      "asset": { … }, "amount": "1250000000", "amount_formatted": "125" },
    { "account": { "id": "acct_…", "type": "customer_liability", "destination": null, "customer": "cus_…" },
      "asset": { … }, "amount": "-1250000000", "amount_formatted": "-125" }
  ],
  "created_at": "…"
}
```
Posting amounts are signed: positive = debit, negative = credit; they sum to zero per asset.

### Balance (customer, per asset)
```json
{ "object": "balance", "customer": "cus_…", "asset": { … },
  "amount": "1250000000", "amount_formatted": "125", "as_of_ledger": null }
```

### Destination balance (per destination and asset)
```json
{ "object": "destination_balance", "destination": "dst_…", "asset": { … },
  "holdings": { "amount": "1200000000", "amount_formatted": "120" },
  "suspense": { "amount": "500000000", "amount_formatted": "50" },
  "unclassified_outflow": { "amount": "300000000", "amount_formatted": "30" },
  "as_of_ledger": null }
```
Balances are summed from postings at request time (FR-LED-7). Liability accounts (customer,
suspense) are shown as positive amounts owed. `as_of_ledger` echoes the query parameter: only
postings up to and including that ledger count. Both lists are unpaginated.

### Reconciliation run
```json
{
  "id": "rec_…", "object": "reconciliation_run", "environment": "testnet",
  "status": "discrepancy", "status_reason": null,
  "scope": { "destinations": ["dst_…"], "assets": null },
  "requested_by": { "type": "user", "id": "usr_…" },
  "snapshot_ledger": 1234600,
  "summary": { "items": 1, "matched": 0, "discrepancies": 1, "unbalanced_assets": 0 },
  "started_at": "…", "finished_at": "…",
  "items": [ { "destination": "dst_…", "asset": { … }, "ledger": 1234600,
               "onchain_balance": { "amount": "1200000000", "amount_formatted": "120" },
               "ledger_balance": { "amount": "1250000000", "amount_formatted": "125" },
               "difference": { "amount": "-50000000", "amount_formatted": "-5" },
               "suspense": { … }, "unclassified_outflow": { … },
               "status": "discrepancy", "flags": [], "exception": "exc_…" } ],
  "asset_checks": [ { "asset": { … }, "ledger": 1234600, "holdings": { … }, "customer_liability": { … },
                      "suspense": { … }, "unclassified_outflow": { … }, "treasury_out": { … },
                      "adjustments": { … }, "imbalance": { "amount": "0", "amount_formatted": "0" },
                      "balanced": true, "flags": [], "exception": null } ]
}
```
`POST` answers `201` with the run as `running`; the worker finishes it, usually within seconds. `items`
and `asset_checks` come only with `GET /{id}`; the rest is what lists, the `POST` answer and
`reconciliation.completed` carry. In `scope`, null means all. `status_reason` is set exactly for
`incomplete` and `failed` runs: nothing was compared. Signs follow `GET /v1/balances`: money owed
(`customer_liability`, `suspense`) is positive.

### Exception
```json
{ "id": "exc_…", "object": "exception", "environment": "testnet", "type": "unmatched_deposit",
  "severity": "warning", "status": "resolved", "title": "Deposit with unknown routing id",
  "subject": { "type": "deposit", "id": "dep_…" }, "details": { "routing_id": "1002" },
  "opened_at": "…", "resolved_at": "…", "resolution_note": "Refunded on chain.",
  "trail": [
    { "action": "opened", "status": null, "note": null, "actor": { "type": "system", "id": null }, "created_at": "…" },
    { "action": "status_changed", "status": "resolved", "note": "Refunded on chain.",
      "actor": { "type": "user", "id": "usr_…" }, "created_at": "…" } ] }
```
Statuses: `open` → `investigating` → `resolved` or `dismissed` (any order between the first two;
the last two are final). `subject` is a `deposit`, an `outflow`, a `chain_event`, a
`webhook_endpoint`, a `destination` or `null`.
`trail` appears only with `expand[]=trail`; it is the same object as `data.object` of
`exception.opened` and `exception.resolved`, without the trail. `PATCH` is not idempotent (it
takes no `Idempotency-Key`): repeating a status change is harmless, repeating a note adds it twice.

### Event (event log)
```json
{ "id": "evt_…", "object": "event", "type": "exception.resolved", "api_version": "2026-12-15",
  "created_at": "…", "environment": "testnet", "data": { "object": { "id": "exc_…", "object": "exception", … } } }
```
The envelope webhooks deliver (ADR-0010). `data.object` is the snapshot taken when the event
happened; read the resource for its current state.

### Indexer status
```json
{ "object": "indexer_status", "network": "stellar:testnet", "status": "ok", "halt_reason": null,
  "latest_ledger": 1234610, "processed_ledger": 1234607, "lag_ledgers": 3,
  "pending_events": 0, "updated_at": "…" }
```
`status`: `ok`, `behind` (more than 60 ledgers, about five minutes), `halted` (`halt_reason`
`gap`, `reset` or `error`), `paused`, `idle` (no destination watched yet) or `unknown` (no RPC
answer, or nothing read yet). It covers all streams of the network that watch destinations, so
it reports the slowest one and the worst state; it never names other tenants' destinations.

### Member
```json
{ "id": "mem_…", "object": "member", "user": "usr_…", "email": "dana@example.com", "name": "Dana Lee",
  "role": "admin", "two_factor_enabled": true, "created_at": "…" }
```
Members belong to the organization, not to an environment.

### Invitation
```json
{ "id": "inv_…", "object": "invitation", "email": "erin@example.com", "role": "developer",
  "status": "pending", "invited_by": "usr_…", "expires_at": "…", "created_at": "…" }
```
The email links to the dashboard's `/invitations/inv_…` page. The person signs in (or signs up)
with that address and accepts through Better Auth with the invitation's UUID
(`parsePublicId("inv", id)`).

### API key (creation response, the only time `secret` appears)
```json
{ "id": "key_…", "object": "api_key", "name": "Backend prod", "environment": "testnet",
  "prefix": "ck_test_7Hq2Lm9x", "last4": "kP3d", "permissions": ["customers:write", "deposits:read"],
  "secret": "ck_test_7Hq2Lm9x_…full…", "created_at": "…" }
```

### Webhook endpoint (creation and rotation responses, the only times `secret` appears)
```json
{ "id": "we_…", "object": "webhook_endpoint", "environment": "testnet",
  "url": "https://merchant.example/webhooks/centrava", "description": "Order service",
  "event_types": ["deposit.credited", "deposit.unmatched"], "status": "enabled",
  "previous_secret_expires_at": null, "secret": "whsec_…", "created_at": "…", "updated_at": "…" }
```
