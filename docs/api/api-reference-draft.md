# API Reference — Draft (pre-OpenAPI)

> **Status:** Draft. The OpenAPI 3.1 document generated from `packages/schemas` becomes the
> authoritative reference in Phase 5. This draft fixes resource shapes early so web, SDK and docs
> work can proceed in parallel.
> Conventions: [`api-guidelines.md`](api-guidelines.md).

## Endpoint summary

| Method | Path | Permission | MVP | Notes |
|---|---|---|---|---|
| `GET` | `/v1/organization` | `org:read` | ✅ | current org + environment (spec's `/v1/businesses/me`) |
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
| `GET` | `/v1/customers/{id}/balances` | `balances:read` | ✅ | per asset |
| `POST` | `/v1/deposit-addresses` | `deposit_addresses:write` | ✅ | **Idempotency-Key required**; get-or-create per (customer, destination, strategy) |
| `GET` | `/v1/deposit-addresses` | `deposit_addresses:read` | ✅ | filters `customer`, `destination` |
| `GET` | `/v1/deposit-addresses/{id}` | `deposit_addresses:read` | ✅ | |
| `POST` | `/v1/deposit-addresses/{id}/disable` | `deposit_addresses:write` | S | final; audited; built in P5-T09 |
| `GET` | `/v1/deposits` | `deposits:read` | ✅ | filters: status, customer, destination, asset, created, ledger |
| `GET` | `/v1/deposits/{id}` | `deposits:read` | ✅ | `expand[]=customer,journal_entry,evidence` |
| `POST` | `/v1/deposits/{id}/attribute` | `deposits:attribute` | Beta | manual attribution; reason required |
| `GET` | `/v1/outflows` · `/v1/outflows/{id}` | `outflows:read` | ✅ | |
| `POST` | `/v1/outflows/{id}/classify` | `outflows:write` | Beta | |
| `GET` | `/v1/balances` | `balances:read` | ✅ | org-level per destination + asset |
| `GET` | `/v1/ledger/entries` | `ledger:read` | ✅ | journal entries with postings |
| `POST` | `/v1/reconciliation-runs` | `reconciliation:run` | ✅ | |
| `GET` | `/v1/reconciliation-runs` · `/{id}` | `reconciliation:read` | ✅ | items inline |
| `GET` | `/v1/exceptions` · `/{id}` | `exceptions:read` | ✅ | |
| `PATCH` | `/v1/exceptions/{id}` | `exceptions:write` | ✅ | status + note |
| `GET` | `/v1/events` · `/{id}` | `events:read` | ✅ | event log |
| `POST` | `/v1/webhook-endpoints` | `webhooks:write` | ✅ | returns secret once |
| `GET` | `/v1/webhook-endpoints` · `/{id}` | `webhooks:read` | ✅ | |
| `PATCH` · `DELETE` | `/v1/webhook-endpoints/{id}` | `webhooks:write` | ✅ | |
| `POST` | `/v1/webhook-endpoints/{id}/rotate-secret` | `webhooks:write` | ✅ | |
| `POST` | `/v1/webhook-endpoints/{id}/test` | `webhooks:write` | ✅ | sends `ping` |
| `GET` | `/v1/webhook-deliveries` · `/{id}` | `webhooks:read` | ✅ | attempts inline |
| `POST` | `/v1/webhook-deliveries/{id}/retry` | `webhooks:write` | ✅ | |
| `POST` | `/v1/api-keys` | `api_keys:write` | ✅ | **dashboard session only**; returns secret once |
| `GET` | `/v1/api-keys` | `api_keys:read` | ✅ | metadata only |
| `POST` | `/v1/api-keys/{id}/revoke` | `api_keys:write` | ✅ | session only |
| `GET` | `/v1/audit-logs` | `audit:read` | ✅ | session only |
| `GET` | `/v1/indexer/status` | `indexer:read` | ✅ | lag per network (platform-level, read-only) |
| `POST` | `/v1/indexer/replays` | `indexer:replay` | S | platform operators (MVP) |

Member, invitation and session endpoints are served by Better Auth under `/v1/auth/*`, and
documented separately. Spec's `/v1/withdrawals` is **removed** (non-custodial, ADR-0003). Beta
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
  "amount": "1250000000", "amount_formatted": "125.0000000",
  "network": "stellar:testnet",
  "transaction_hash": "3f9a…", "ledger": 1234567, "operation_index": 0, "event_index": 1,
  "ledger_closed_at": "…",
  "from": "GABC…", "to": "CDLZ…", "routing": { "kind": "u64", "value": "8371926450012345678" },
  "journal_entry": "je_01jf…",
  "created_at": "…"
}
```
`status` ∈ `credited | unmatched | failed` (derived, see indexer-and-processing §4.2).
`expand[]=evidence` adds `{ "chain_event": { "id", "event_id", "topics_xdr", "value_xdr", "decoder_version" }, "explorer_url": "…" }`.

### Balance
```json
{ "object": "balance", "customer": "cus_…", "asset": { … }, "ledger": 1234600,
  "amount": "1250000000", "amount_formatted": "125.0000000" }
```

### Reconciliation run
```json
{
  "id": "rec_…", "object": "reconciliation_run", "status": "discrepancy", "snapshot_ledger": 1234600,
  "items": [ { "destination": "dst_…", "asset": { … }, "onchain_balance": "1200000000",
               "ledger_vault_balance": "1250000000", "diff": "-50000000",
               "components": { "customer_liability_total": "…", "suspense_total": "…", "unclassified_outflow_total": "…" },
               "identity_ok": true, "status": "discrepancy", "exception": "exc_…" } ],
  "started_at": "…", "finished_at": "…"
}
```

### Exception
```json
{ "id": "exc_…", "object": "exception", "type": "unmatched_deposit", "severity": "warning",
  "status": "open", "title": "Deposit with unknown routing id",
  "subject": { "type": "deposit", "id": "dep_…" }, "details": { "routing_id": "1002" },
  "opened_at": "…", "resolved_at": null, "trail": [ … ] }
```

### API key (creation response, the only time `secret` appears)
```json
{ "id": "key_…", "object": "api_key", "name": "Backend prod", "environment": "testnet",
  "prefix": "ck_test_7Hq2Lm9x", "last4": "kP3d", "permissions": ["customers:write", "deposits:read"],
  "secret": "ck_test_7Hq2Lm9x_…full…", "created_at": "…" }
```

### Webhook endpoint (creation response, the only time `secret` appears)
```json
{ "id": "we_…", "object": "webhook_endpoint", "url": "https://merchant.example/webhooks/centrava",
  "event_types": ["deposit.credited", "deposit.unmatched"], "status": "enabled",
  "secret": "whsec_…", "created_at": "…" }
```
