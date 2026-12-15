# Glossary

One definition per term. Code, UI copy and docs MUST use these words consistently.

## Centrava domain

| Term | Definition |
|---|---|
| **Organization** | A business using Centrava (tenant). Owns everything else. Code: `org`. |
| **Member** | A user who belongs to an organization, with a role (`owner`, `admin`, `developer`, `operator`, `viewer`). |
| **Environment** | `testnet` or `mainnet`. Every tenant-owned record belongs to exactly one environment. Data never crosses environments (like Stripe's test mode). |
| **Customer** | An end customer *of the organization*: the person or account whose deposits are attributed. Centrava stores the business's reference (`external_ref`), not personal data. |
| **Destination** | An on-chain receiving address **owned by the organization**: a vault contract (`C…`) or a Stellar account (`G…`). Centrava watches it but never controls it. |
| **Deposit address** | What a customer pays to. A routing ID allocated for one customer on one destination, encoded per strategy: a `W…` address, an `M…` address, or `G…` + memo. Asset-agnostic. |
| **Routing strategy** | How a deposit address is encoded and decoded: `stellar.muxed_contract` (W), `stellar.muxed_account` (M), `stellar.memo_id` (G + memo). |
| **Routing ID** | The 64-bit number that identifies a customer on a destination. On-chain it appears as `to_muxed_id`. Allocated randomly within [1, 2^63−1]. Also called "muxed ID". |
| **Chain event** | A raw event read from the network, stored unchanged as evidence (`chain_events`). |
| **Deposit** | A normalized inbound transfer to a watched destination, derived from exactly one chain event. |
| **Outflow** | A normalized outbound transfer *from* a watched destination. Required for reconciliation. |
| **Attribution** | Deciding which customer a deposit belongs to. Results: `attributed`, `unmatched`, `manually_attributed`. |
| **Unmatched deposit** | A valid inbound transfer that cannot safely be assigned to a customer (no routing ID, unknown ID, unsupported memo type). Posted to **suspense**, never dropped. |
| **Exception** | An item needing human attention: unmatched deposit, unsupported asset, indexer gap, reconciliation discrepancy, posting failure, webhook dead-letter. Has a status and a resolution trail. |
| **Ledger account** | A named balance bucket in the double-entry ledger, per asset (e.g. `customer_liability`, `vault_holdings`, `suspense`). |
| **Journal entry** | One balanced accounting event: a set of postings that sum to zero per asset. Immutable. |
| **Posting** | One line of a journal entry: an account and a signed amount (+ debit, − credit). |
| **Credited** | A deposit whose journal entry moved value into a *customer* liability account. This is the moment integrators should act on. |
| **Reconciliation run** | A point-in-time comparison of on-chain holdings with ledger balances, at a specific ledger sequence. Produces matched or discrepancy items. |
| **Cursor** | The durable position of the indexer in the chain event stream (per network and stream). |
| **Replay** | Reprocessing already-ingested chain events. Always safe, because processing is idempotent. |
| **Backfill** | Fetching historical events older than the RPC retention window, from an archive source. |
| **Webhook endpoint** | A URL configured by the organization to receive signed event notifications. |
| **Event (webhook)** | An immutable notification object (`evt_…`) with a stable ID. Retries reuse the same ID. |
| **Delivery attempt** | One HTTP attempt to deliver an event to an endpoint. |
| **API key** | A secret credential for server-to-server API access, scoped to one organization, one environment and a set of permissions. |

## Stellar terms

| Term | Definition |
|---|---|
| **Stellar** | The blockchain network and protocol. Networks: **Mainnet** (real value), **Testnet** (free test value, periodically reset), Futurenet. |
| **Soroban** | Stellar's smart-contract platform (Rust → WebAssembly). |
| **Ledger** | Stellar's equivalent of a block. Closes roughly every 5–6 seconds and has a sequence number. |
| **SCP** | Stellar Consensus Protocol. Gives final ledgers with no re-organisations. |
| **CAP** | Core Advancement Proposal: a protocol change. **SEP**: Stellar Ecosystem Proposal, a standard (e.g. SEP-23 address encoding, SEP-41 token interface). |
| **Strkey** | Stellar's base32 text encoding for keys and addresses, with a checksum. Prefix shows the type. |
| **`G…`** | Ordinary account address (ed25519 public key). |
| **`M…`** | Muxed account: a `G…` account + 64-bit ID (SEP-23). |
| **`C…`** | Contract address. |
| **`W…`** | Muxed contract address: a `C…` contract + 64-bit ID (CAP-84, Protocol 30). |
| **Memo** | A field on classic transactions (`MEMO_ID`, `MEMO_TEXT`, `MEMO_HASH`, `MEMO_RETURN`). Traditionally used for deposit routing. |
| **SAC** | Stellar Asset Contract: the built-in contract that exposes a classic asset (e.g. USDC, XLM) through the SEP-41 token interface. |
| **SEP-41** | Standard token interface for Soroban (`transfer`, `balance`, …). |
| **Unified events (CAP-67)** | Since Protocol 23, classic payments and SAC calls both emit `transfer`/`mint`/`burn` events in one format, with routing IDs in `to_muxed_id`. |
| **`to_muxed_id`** | The key in a transfer event's `data` map that carries the routing ID (from a W or M address, or from a memo). |
| **Stellar RPC** | The JSON-RPC service for Soroban-era data (`getEvents`, `getLedgers`, `getTransaction`, `simulateTransaction`, …). Keeps a bounded history window (about 7 days by default). |
| **Horizon** | The older REST API for Stellar. Not used by Centrava's indexer. |
| **Galexie** | SDF tool that exports ledger metadata to a data lake. A full-history backfill source. |
| **Stroop** | The smallest unit of a classic Stellar asset: 1 unit = 10,000,000 stroops (7 decimals). |
| **i128** | 128-bit signed integer. The amount type in SEP-41 / SAC events. |

## Engineering terms

See [`../learning/concepts-explained.md`](../learning/concepts-explained.md) for plain-language
explanations of idempotency, transactional outbox, double-entry, RLS, HMAC, SSRF, TypeID and
others.
