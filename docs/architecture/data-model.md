# Data Model (PostgreSQL)

> **Status:** Proposed. Final DDL lives in `packages/db` (Drizzle schema + SQL migrations). This
> document is the design intent; the migration files are the truth once written.
> **Related:** ADR-0006 (Postgres), ADR-0007 (ledger), ADR-0012 (amounts), ADR-0017 (IDs)

## 1. Conventions

| Topic | Rule |
|---|---|
| Engine | PostgreSQL **17+**. No extensions required beyond `pgcrypto`. `pg_uuidv7` is optional; we generate UUIDv7 in the application. |
| Primary keys | `id uuid` (UUIDv7, time-ordered). The API exposes **TypeIDs** (`cus_01h…`): a prefix plus the base32 UUID. Prefix is per table (§5). |
| Tenancy | Every tenant-owned table has `org_id uuid NOT NULL` + `environment environment NOT NULL` (`'testnet' \| 'mainnet'`). |
| Chain rows | Chain-derived rows have `network network NOT NULL` + `network_epoch int NOT NULL DEFAULT 1` (testnet resets). |
| Money | `NUMERIC(39,0)` raw units. Never `float`/`real`/`double`/`money`. |
| Routing IDs | `bigint` (allocation range [1, 2^63−1] guarantees fit). Raw on-chain values outside that range are stored as `text` in `routing_value`. |
| Time | `timestamptz(3)` (milliseconds, the precision of a JavaScript date), stored in UTC. Chain times come from `ledger_closed_at` (ms precision since CAP-88). |
| Naming | `snake_case`, plural table names, `*_at` timestamps, `*_id` foreign keys, enums as Postgres enum types. |
| Soft delete | Not used for financial or evidence tables. Config tables use `status` (`active`/`disabled`/`archived`). |
| Migrations | Forward-only and reviewed. Expand → migrate → contract for breaking changes. Never edit an applied migration. |

## 2. Database roles and RLS

| Role | Used by | Privileges |
|---|---|---|
| `centrava_owner` | migrations only | owns schema |
| `centrava_app` | api | DML on tenant tables, **subject to RLS** (`FORCE ROW LEVEL SECURITY`); no UPDATE/DELETE on ledger and audit tables; no access to secret columns (§4.10a) |
| `centrava_system` | indexer, worker | DML needed for processing; `BYPASSRLS` (global chain processing); same ledger and audit restrictions |
| `centrava_auth` | api (authentication only) | the identity tables of §4.1 and the columns needed to verify an API key (§4.10a), nothing else; `BYPASSRLS`, because sign-up, sign-in, creating an organization and verifying a key happen before any tenant is known |
| `centrava_readonly` | analytics, support (optional) | SELECT on non-secret columns |

The roles are **created outside migrations**, with these fixed names, before the first migration
runs (locally by `infra/compose/postgres/create-roles.sh`; in production by the operator, see
[`packages/db/README.md`](../../packages/db/README.md#database-roles)). Role attributes
(`LOGIN`, `BYPASSRLS`) need superuser rights that the migration role must not have, and the names
must be fixed so migrations can `GRANT` to them. `centrava_readonly` is a `NOLOGIN` group role:
grant it to a separate login when needed. `centrava_app`, `centrava_system` and `centrava_auth`
are `NOINHERIT` and cannot `SET ROLE` to anything. The API holds two connection pools: one as
`centrava_app` for everything we write (always inside `tenantTx`), and a small one as
`centrava_auth` used only by Better Auth (`createAuthDatabase`). Migrations grant table privileges **explicitly per table** (no
`ALTER DEFAULT PRIVILEGES`), so every grant is visible in review.

RLS policy on every tenant table:

```sql
ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON customers
  USING      (org_id = app_current_org_id() AND environment = app_current_environment())
  WITH CHECK (org_id = app_current_org_id() AND environment = app_current_environment());
```

The API's DB helper runs every request inside a transaction that begins with
`SELECT set_config('app.org_id', $1, true), set_config('app.environment', $2, true)`
(`true` = transaction-local, so it is safe with connection pools). The helper functions
`app_current_org_id()` and `app_current_environment()` (migration `0001`) read those settings and
raise `insufficient_privilege` (SQLSTATE `42501`) when a setting is **missing or empty**, so
queries without a tenant context fail closed. A plain `current_setting('app.org_id')` is not
enough on its own: once a setting has been used on a pooled connection it reads back as `''`
after the transaction ends instead of raising. `FORCE ROW LEVEL SECURITY` makes the policy apply
to the table owner too. This is covered by `packages/db/test/integration/tenant-context.test.ts`.

## 3. Entity relationship overview

```mermaid
erDiagram
    organizations ||--o{ members : has
    users ||--o{ members : is
    organizations ||--o{ destinations : owns
    destinations ||--o{ destination_assets : allows
    assets ||--o{ destination_assets : ""
    organizations ||--o{ customers : has
    customers ||--o{ deposit_addresses : has
    destinations ||--o{ deposit_addresses : "routes to"
    chain_events ||--o{ deposits : "evidence for"
    chain_events ||--o{ outflows : "evidence for"
    deposit_addresses |o--o{ deposits : "attributed via"
    deposits ||--|| journal_entries : "posted as"
    outflows ||--|| journal_entries : "posted as"
    journal_entries ||--|{ ledger_postings : contains
    ledger_accounts ||--o{ ledger_postings : ""
    reconciliation_runs ||--|{ reconciliation_items : contains
    organizations ||--o{ exceptions : has
    organizations ||--o{ webhook_endpoints : has
    outbox_events ||--o{ webhook_deliveries : "fan-out"
    webhook_endpoints ||--o{ webhook_deliveries : ""
    webhook_deliveries ||--|{ webhook_attempts : ""
    organizations ||--o{ api_keys : has
    organizations ||--o{ audit_logs : has
```

## 4. Tables

### 4.1 Identity and access

Better Auth (1.7.32, ADR-0009) owns the core auth tables (`users`, `sessions`, `accounts`,
`verifications`, `two_factors`) and, through its organization plugin, `organizations`, `members`
and `invitations`. They are mapped in Drizzle (`packages/db/src/schema/auth.ts`, migrations `0015`
and `0016`) with Better Auth's field names, snake_case columns, UUIDv7 keys and our own
constraints (`organizations` already existed, with Better Auth's column set, V32):

| Table | Key columns (ours in **bold**) |
|---|---|
| `users` | id, name, email (unique), email_verified, image, two_factor_enabled, terms_version, terms_accepted_at (both set at sign-up and never changed, ADR-0023; null for older accounts), created_at, updated_at |
| `sessions` | id, user_id, token (unique), expires_at, ip_address, user_agent, active_organization_id, created_at, updated_at. **Trigger `sessions_cap_lifetime`**: `created_at` never changes and `expires_at` is capped at `created_at + 30 days` |
| `accounts` | id, user_id, account_id, provider_id, password (scrypt hash), OAuth token columns (unused: no social sign-in) |
| `verifications` | id, identifier, value, expires_at: email verification and password reset tokens (1 hour) |
| `two_factors` | id, user_id (unique), secret and backup_codes (both encrypted by Better Auth), verified, failed_verification_count, locked_until |
| `organizations` | id, name, slug, logo, metadata, **mainnet_enabled bool default false**, **require_2fa bool default false**, created_at. Created in P2-T03 because other tables reference it; RLS policy: `id = app_current_org_id()` |
| `members` | id, organization_id, user_id, role, created_at. **CHECK: exactly one of `owner`/`admin`/`developer`/`operator`/`viewer`**; unique (organization_id, user_id) |
| `invitations` | id, organization_id, email (**lower-case**, CHECK), role (same CHECK), status (`pending`/`accepted`/`rejected`/`canceled`), expires_at, inviter_id. **One pending invitation per (organization_id, email)** (partial unique index, migration 0023) |

Custom roles are supported by the organization plugin in the pinned version (V59): our five roles
are defined with its access control, so `members.role` stays in Better Auth's table. Better Auth's
own member, invitation and organization-settings endpoints are switched off: our API manages them
(P5-T12), and Better Auth only creates organizations and lets an invitee accept or decline.

`users`, `sessions`, `accounts`, `verifications` and `two_factors` belong to a person, not a tenant:
they have no RLS and **only `centrava_auth` has privileges on them**, so no other service can read
password hashes, session tokens or 2FA secrets. The one exception (migration 0040): `centrava_system`
may read `id` and `expires_at` of `sessions` and `verifications` and delete rows, for the daily clean-up. `members` and `invitations` are tenant data: the
tenant policy (`organization_id = app_current_org_id()`) is enabled and forced. Since P5-T12 the
API changes them itself, inside a tenant transaction with its audit entry (migration 0024).

| Table | `centrava_auth` (Better Auth) | `centrava_app`, `centrava_readonly` |
|---|---|---|
| users | SELECT, INSERT; UPDATE name, image, email_verified, two_factor_enabled, updated_at | none |
| sessions | SELECT, INSERT, **DELETE** (sign-out, revocation); UPDATE expires_at, updated_at, active_organization_id, ip_address, user_agent | none |
| accounts | SELECT, INSERT; UPDATE password, updated_at | none |
| verifications | SELECT, INSERT, **DELETE** (used tokens); UPDATE value, expires_at, updated_at | none |
| two_factors | SELECT, INSERT, **DELETE** (2FA turned off); UPDATE secret, backup_codes, verified, failed_verification_count, locked_until | none |
| organizations | SELECT, INSERT; UPDATE name, slug, logo, metadata (never `mainnet_enabled`, `require_2fa`) | SELECT (§4.3); app: UPDATE name, require_2fa |
| members | SELECT, INSERT; UPDATE role | SELECT; app: UPDATE role, **DELETE** (removal) |
| invitations | SELECT, INSERT; UPDATE status | SELECT; app: INSERT, UPDATE status |

Email changes, account deletion and organization deletion have no privileges at all: those Better
Auth endpoints are also switched off (`apps/api/src/auth/auth-endpoints.ts`).

Member management (P5-T12, migration 0024):

- **At least one owner.** The trigger `members_keep_an_owner` (after a role change or delete of an
  owner row) refuses the change when no owner would remain (constraint name
  `members_last_owner`). It takes a per-organization advisory lock first
  (`lock_organization_members(org)`, which the API also takes before its own checks), so two
  owners demoting each other at the same moment cannot both succeed. It runs as the caller, for
  the API and Better Auth alike.
- **Member list with names.** The API role cannot read `users` (no row-level security there, so a
  grant would expose every user). `organization_members()` (SECURITY DEFINER) returns the current
  tenant's members with only `email`, `name` and `two_factor_enabled` from `users`, and raises an
  error without a tenant context.
- A removed member's sessions stay valid but no longer resolve to the organization (principal
  resolution checks the membership on every request). API keys they created belong to the
  organization and keep working.

### 4.2 Assets and destinations

```
assets                                  -- global catalogue per network (not tenant-scoped)
  id uuid pk
  network network, network_epoch int
  contract_id text            -- C… SAC or SEP-41 contract
  kind asset_kind             -- 'sac_native' | 'sac_classic' | 'sep41'
  code text, issuer text null -- issuer only for classic assets
  decimals smallint           -- 0–38; always 7 for a SAC
  display_symbol text, display_name text
  verified bool               -- contract_id == derived SAC id (see stellar-integration §4.2); never true for sep41
  UNIQUE (network, network_epoch, contract_id)

destinations
  id uuid pk, org_id, environment, network, network_epoch
  kind destination_kind       -- 'vault_contract' | 'stellar_account' (Beta)
  address text                -- C… or G… (base address, never W/M); CHECK matches kind
  label text
  status destination_status   -- 'active' | 'allocation_paused' | 'archived'
  created_by uuid null        -- user or API key; the audit log has the full record
  watch_from_ledger int null  -- first ledger whose payments count (latest ledger at registration;
                              --   set by the API, P5-T08); null → the indexer starts at the oldest ledger the RPC keeps
  created_at
  UNIQUE (network, network_epoch, address)        -- one org per on-chain address
  CHECK (environment = 'mainnet') = (network = 'stellar:mainnet')

destination_assets                      -- asset allow-list
  org_id, environment, destination_id, asset_id, network, network_epoch
  asset_verified bool         -- always true (CHECK); lets the foreign key require a verified asset
  enabled bool, added_by, added_at
  PRIMARY KEY (destination_id, asset_id)
```

`network` is `stellar:local | stellar:testnet | stellar:mainnet`, spelled as in the API.
`stellar:local` (development and CI) belongs to the `testnet` environment.

`UNIQUE (network, network_epoch, address)` is global on purpose. Two organizations cannot watch
the same address, which prevents one tenant from seeing another's deposits. Ownership
verification (prove control by signing a challenge) is in the Beta backlog.

**Fake-token defence in the database.** Foreign keys allow an allow-list entry only for the
tenant's own destination, an asset on the same network and epoch, and a **verified** asset. No
service role can write `assets`: only migrations and seeds add to the catalogue. SEP-41 tokens
that are not SACs therefore cannot be allow-listed; supporting them needs a new decision.
Removing an asset (`DELETE` in the API) sets `enabled = false`, so who added it stays on record.

### 4.3 Customers and deposit addresses

```
customers
  id, org_id, environment
  external_ref text            -- business's own id, 1–255 characters; UNIQUE (org_id, environment, external_ref)
  display_name text null       -- optional; avoid PII
  metadata jsonb default '{}'  -- CHECK: a JSON object; API: ≤ 50 keys (1–40 chars: letters, digits, _ . -),
                               --   string values ≤ 500 chars, ≤ 8 KB in all
  status ('active'|'archived'), created_at, updated_at

deposit_addresses
  id, org_id, environment, customer_id, destination_id
  strategy routing_strategy    -- 'stellar.muxed_contract' | 'stellar.muxed_account' | 'stellar.memo_id'
  routing_id bigint            -- CHECK (routing_id BETWEEN 1 AND 9223372036854775807)
  encoded_address text         -- W… / M… / G…; CHECK matches strategy
  memo_type text null, memo_value text null     -- memo strategy only: 'id' and the routing_id
  encoding_version smallint
  status ('active'|'disabled'), created_at, disabled_at, disabled_by
  UNIQUE (destination_id, routing_id)           -- routing ids never reused, even after disable
  UNIQUE (destination_id, customer_id, strategy) WHERE status = 'active'
  INDEX (org_id, environment, encoded_address)  -- look up an address (0032)
```

**Tenant-safe foreign keys.** PostgreSQL does not apply RLS to foreign-key checks, so a plain
`customer_id` reference could point at another tenant's customer. References between tenant
tables therefore include `org_id` and `environment`, backed by
`UNIQUE (org_id, environment, id)` on the target. Use the same pattern for new tenant tables.

**What services may change.** `UPDATE` is granted per column; everything else is fixed after
insert, and no service role has `DELETE`:

| Table | `centrava_app` may update |
|---|---|
| `destinations` | `label`, `status` |
| `destination_assets` | `enabled` |
| `customers` | `display_name`, `metadata`, `status`, `updated_at` |
| `deposit_addresses` | `status`, `disabled_at`, `disabled_by` |
| `organizations`, `assets` | nothing (organizations are created by Better Auth through `centrava_auth`, §4.1) |

`centrava_system` and `centrava_readonly` only read these tables.

### 4.4 Indexer

```
indexer_streams
  id, network, network_epoch
  source ('rpc_events'|'ledger_meta'), destination_group int
  cursor text null, cursor_ledger int null      -- both null until the first page is stored
  status ('running'|'halted_gap'|'halted_reset'|'halted_error'|'paused')
  range_start int null, range_end int null      -- set for backfill streams
  updated_at
  UNIQUE (network, network_epoch, source, destination_group) WHERE range_start IS NULL

stream_watches                          -- which stream watches which destination (P4-T04)
  id, network, network_epoch
  stream_id, destination_id             -- FKs (with network and epoch) to both; UNIQUE (destination_id)
  address text                          -- copied from the destination (addresses never change)
  watch_from_ledger int null            -- copied from destinations.watch_from_ledger
  status ('catching_up'|'watching')     -- the only column the indexer may update
  created_at, updated_at
                                        -- at most 5 per stream (enforced by the assignment, under a lock)

chain_events                            -- global evidence, not tenant-scoped (system role only)
  id, network, network_epoch, stream_id
  event_id text                -- RPC id (TOID-based); UNIQUE (network, network_epoch, event_id)
  ledger int, ledger_closed_at timestamptz
  tx_hash text, operation_index int, event_index int
  contract_id text, event_type text            -- 'contract' | 'system'
  topics_xdr text[], value_xdr text            -- base64 XDR exactly as received
  processing_status ('pending'|'processed'|'ignored'|'failed')
  attempts int default 0, last_error text null
  decoder_version smallint null, processed_at timestamptz null   -- required when processed or ignored
  ingested_at timestamptz
  INDEX (network, network_epoch, ledger, event_id) WHERE processing_status = 'pending'
  INDEX (network, network_epoch, ledger)       -- replay ranges

replay_requests
  id, network, network_epoch, ledger_from, ledger_to, destination_id null
  requested_by, reason text, status ('pending'|'running'|'completed'|'failed')
  created_at, completed_at, affected_count int
```

`topics_xdr` and `value_xdr` deliberately have no format checks. Anyone can publish a contract that
emits odd events, and refusing to store one would stop the whole stream.

The API role has no access to these three tables. When the API needs a deposit's evidence
(`expand[]=evidence`, P5-T10), it gets a policy limited to events of the tenant's own deposits.
It reads only `network` and `network_epoch` of `indexer_streams` (to store a new destination under
the current epoch), and reaches `chain_events` and `replay_requests` through one function only:
`request_destination_catch_up_replay(destination, replay_id, requested_by)` (migration 0019,
SECURITY DEFINER). Right after registration, it checks that the destination is the caller's own
and at most 15 minutes old, derives the address's topic in SQL (`stellar_address_topic`), and if
stored events from `watch_from_ledger` on name it, records one replay of that range (verification
log O15).

`GET /v1/indexer/status` (P5-T11) reads `indexer_status(network)` (migration 0022, SECURITY
DEFINER, granted to the API and read-only roles). It returns one aggregate row for the network's
current epoch and never a stream ID or address: the number of live streams that watch at least
one destination, their worst status (`halted_reset` > `halted_gap` > `halted_error` > `paused` >
`running`), their lowest cursor ledger (null while any of them has read nothing), the count of
`pending` chain events and the newest `updated_at`. Streams that watch nothing are ignored. A
stream is set back to `running` only by the operator command `pnpm db:resume-stream`, which runs
as the indexer role and writes an `indexer.stream_resumed` audit row (platform organization).

### 4.5 Deposits and outflows

```
deposits
  id, org_id, environment, network, network_epoch
  destination_id, deposit_address_id null, customer_id null
  chain_event_id
  tx_hash, operation_index, event_index, ledger_seq, ledger_closed_at
  asset_id, amount numeric(39,0) CHECK (amount between 1 and the i128 maximum)
  from_address text null       -- null when minted by the issuer
  to_address text
  routing_kind ('u64'|'text'|'bytes'|'none'), routing_value text null
  chain_status ('observed'|'confirmed')
  attribution_status ('attributed'|'unmatched'|'manually_attributed')
  unmatched_reason ('no_routing_id'|'unknown_routing_id'|'address_disabled'|'unsupported_memo_type') null
  posting_status ('posted'|'failed')
  reconciliation_status ('unreconciled'|'reconciled'|'discrepancy')
  journal_entry_id             -- set exactly when posted; foreign key checked at commit
  decoder_version smallint, created_at
  UNIQUE (network, network_epoch, tx_hash, operation_index, event_index, destination_id)
  UNIQUE (chain_event_id, destination_id)
  UNIQUE (org_id, environment, id), INDEX (org_id, environment, customer_id, id)
  INDEX (org_id, environment, id) WHERE attribution_status = 'unmatched'
  INDEX (org_id, environment, id) WHERE posting_status = 'failed'  -- 0039
  INDEX (destination_id, asset_id, ledger_seq)  -- reconciliation

outflows
  same shape minus routing/attribution
  kind ('transfer'|'burn'|'clawback')  -- CHECK: only a transfer has a to_address (migration 0020)
  from_address text            -- the destination
  to_address text null         -- null when burned or clawed back
  classification_status ('unclassified'|'customer_withdrawal'|'treasury'|'refund')
  classified_by null, classified_at null
  same unique keys
```

IDs are time-ordered (UUIDv7) and lists page by ID, so the list indexes end in `id`, not
`created_at`. `ledger_accounts` and `outbox_events` have the same kind of partial index on
(org_id, environment, type, id) for their rare types (0039). `deposits` and `outflows` also have an index on (org_id, environment, created_at)
(migration 0033) for time ranges and the totals of a period.

**Rules the database enforces** (foreign keys and checks, on top of the processor's own logic):

| Rule | How |
|---|---|
| One event creates at most one deposit and one outflow per destination | the two unique keys |
| Only allow-listed, verified assets can appear, in **both directions** | foreign key to `destination_assets` |
| The credited customer owns the address that was paid | foreign key `(deposit_address_id, customer_id)` |
| The address belongs to the paid destination | foreign key `(deposit_address_id, destination_id)` |
| `attributed` names a customer and an address; `unmatched` has a reason and no customer | check |
| `address_disabled` keeps the address, so an operator sees whose it was | check |

`centrava_system` may update only processing columns (`chain_events`), cursor and status
(`indexer_streams`), status and result (`replay_requests`) and `reconciliation_status`
(`deposits`, `outflows`). `centrava_app` only reads `deposits` and `outflows`; manual attribution
and classification (Beta) will need new grants.

`centrava_app` cannot read `chain_events`: the table holds every tenant's watched events, and
would show which addresses other organizations watch. The API shows a movement's evidence through
`movement_evidence(uuid[])` (migration 0021, `SECURITY DEFINER`), which returns only events that a
deposit or outflow of the caller's tenant context points to. API reads of these tables (P5-T10)
live in `packages/db/src/movements.ts` and `ledger-reads.ts`.

### 4.6 Ledger

```
ledger_accounts                         -- immutable
  id, org_id, environment, asset_id
  type ('vault_holdings'|'customer_liability'|'suspense'|'unclassified_outflow'|'treasury_out'|'adjustments')
  destination_id null, customer_id null -- CHECK: which of them is set depends on the type
  normal_balance ('debit'|'credit')     -- CHECK: matches the type
  created_at
  UNIQUE NULLS NOT DISTINCT (org_id, environment, asset_id, type, destination_id, customer_id)

journal_entries                         -- immutable
  id, org_id, environment
  type journal_entry_type
  source_type text, source_id uuid      -- e.g. ('deposit', dep id)
  ledger_seq int                        -- chain ledger, or latest processed ledger for manual entries
  posting_count smallint                -- ≥ 2; checked at commit, so postings cannot be added later
  actor_type ('system'|'user'|'api_key'), actor_id uuid null   -- null exactly for 'system'
  reason text null                      -- required for manual_attribution and reversal
  approved_by uuid null
  reverses_entry_id uuid null           -- set exactly for reversals; UNIQUE (reversed once)
  created_at
  UNIQUE (source_type, source_id) WHERE type IN (chain-derived types)
  INDEX (source_id)                                                -- every entry of a deposit (0039)
  INDEX (org_id, environment, id) WHERE type <> 'deposit_credit'  -- the type filter (0039)

ledger_postings                         -- immutable
  id, journal_entry_id, account_id, asset_id
  amount numeric(39,0) CHECK (amount <> 0)  -- + debit, − credit; i128 range
  ledger_seq int                            -- copied from entry (foreign key), for range queries
  org_id, environment                       -- denormalised for RLS
  INDEX (org_id, environment, account_id, ledger_seq) INCLUDE (amount)  -- balances, from the index alone (0039)
```

Triggers: `postings_balanced` and `entry_balanced` (deferred to commit) and `*_immutable` (see
ledger-and-reconciliation §4). Foreign keys make sure that a posting has its entry's tenant and
`ledger_seq`, and that its account belongs to the same tenant **and asset**.

`deposits.journal_entry_id` and `outflows.journal_entry_id` reference `journal_entries` with a
`DEFERRABLE INITIALLY DEFERRED` foreign key: TX2 inserts the deposit first (a duplicate stops
there) and its entry afterwards. `centrava_system` can only `SELECT` and `INSERT` in the ledger;
`centrava_app` can only `SELECT`.

### 4.7 Exceptions

```
exceptions
  id, org_id, environment
  type ('unmatched_deposit'|'unsupported_asset'|'decode_failed'|'indexer_gap'|'indexer_reset'
        |'reconciliation_discrepancy'|'posting_failed'|'webhook_dead_letter'|'replay_divergence'|'clawback'
        |'webhook_endpoint_disabled')
  severity ('info'|'warning'|'critical')
  status ('open'|'investigating'|'resolved'|'dismissed')
  subject_type text null, subject_id uuid null  -- the deposit / destination / webhook endpoint …; both or neither
  title text, details jsonb (object)
  dedupe_key text                       -- UNIQUE (org_id, environment, dedupe_key) WHERE status IN ('open','investigating')
  opened_at, resolved_at null, resolved_by null, resolution_note text null
                                        -- CHECK: resolved/dismissed ⇔ resolved_at set, and then a non-blank note

exception_events                        -- append-only trail (immutable trigger)
  id, org_id, environment, exception_id -- tenant-safe foreign key to the exception
  actor_type, actor_id null             -- null exactly for 'system'
  action ('opened'|'commented'|'status_changed'|'linked')
  status null                           -- the new status; set exactly for 'status_changed'
  note text null                        -- required for 'commented'
  created_at
```

The dedupe index lets the indexer report the same problem many times while only one exception
stays open; once it is resolved or dismissed, a new occurrence opens a new exception. Exceptions are
opened by the indexer and worker; the API can change only `status` and the resolution columns.

The API (P5-T11) reads both tables under RLS. `PATCH /v1/exceptions/{id}` locks the row, changes
the status (closing sets `resolved_at`, `resolved_by` (user or API key ID; the trail row tells
which) and `resolution_note`), adds a `status_changed` or `commented` trail row, records the
`exception.status_changed` audit entry and, on closing, stores `exception.resolved` in the outbox,
all in one transaction. A closed exception keeps its status; notes can still be added.

Platform-level exceptions (indexer gap or reset, which affect all tenants on a network) are
stored with `org_id = <platform org>` and fanned out as notices to the affected organizations.
The platform organization is created by migration 0012 with the fixed ID
`01900000-0000-7000-8000-000000000001` (slug `centrava-platform`, exported as
`PLATFORM_ORGANIZATION_ID`). It has no members, and row-level security keeps it invisible to
tenants. The notices to the affected organizations are described in indexer-and-processing §7.2.

```
exception_deposits                      -- append-only (immutable trigger): what a flood exception collected
  deposit_id PK                         -- a deposit is collected once
  org_id, environment, exception_id     -- tenant-safe foreign keys to the deposit and the exception
  created_at
```

**Floods (P8-T04, threat D3).** Anyone can send dust to a public address, so at most 20
(`MAX_SEPARATE_EXCEPTIONS`) `unmatched_deposit` exceptions, and 20 `unsupported_asset` ones, are open one
by one per destination. Later ones go into one collective exception: subject = the destination, dedupe
key `<type>_flood:<destination id>`, details `{destination, collective: true, count, latest}`. It keeps
collecting until someone closes it, even if the separate ones are closed first. It is announced once.
Nothing is lost: every deposit is still posted, still sends `deposit.unmatched`, and is linked in
`exception_deposits`, so `GET /v1/exceptions?deposit=` and `GET /v1/deposits?exception=` work both ways.
A transaction-level advisory lock per destination and type keeps the limit and `count` exact.
`count` counts reports: for unsupported assets, a replay of the same event counts again.

### 4.8 Reconciliation

```
reconciliation_runs
  id, org_id, environment, requested_by_type, requested_by null   -- null exactly for 'system'
  scope jsonb (object)           -- destination ids, asset ids
  snapshot_ledger int null       -- required unless status is running, failed or incomplete
  status ('running'|'matched'|'discrepancy'|'incomplete'|'failed')
  status_reason null             -- set exactly for incomplete and failed: 'indexer_behind'|'indexer_halted'
                                 -- |'balance_unreadable'|'nothing_to_reconcile'|'internal_error'
  attempts int, lease_expires_at null   -- the worker's claim (attempts is the fence); no lease once finished
  started_at, finished_at null   -- null exactly while running
                                 -- trigger: a run can change only while it is running
  INDEX (environment, id) WHERE status = 'running'   -- the worker's queue

reconciliation_items             -- immutable; R1, one row per destination and asset
  id, org_id, environment, run_id, destination_id, asset_id, snapshot_ledger
  onchain_balance numeric(39,0)  -- ≥ 0
  ledger_vault_balance numeric(39,0)
  suspense_total, unclassified_outflow_total numeric(39,0)   -- this destination's, for R3
  sanity_flags text[]            -- suspense_debit_balance, unclassified_outflow_credit_balance
  -- generated by the database (cannot be written):
  diff numeric(39,0)             -- onchain_balance − ledger_vault_balance
  status ('matched'|'discrepancy')  -- matched ⇔ diff = 0   (zero tolerance)
  exception_id null              -- CHECK: set exactly when diff ≠ 0 (same tenant)
  UNIQUE (run_id, destination_id, asset_id)
  FOREIGN KEY (org_id, environment, destination_id) → destinations   (same tenant)
  FOREIGN KEY (destination_id, asset_id) → destination_assets          (allow-listed)

reconciliation_asset_checks      -- immutable; R2, one row per asset
  id, org_id, environment, run_id, asset_id, snapshot_ledger
  vault_holdings_total, customer_liability_total, suspense_total,
  unclassified_outflow_total, treasury_out_total, adjustments_total numeric(39,0)
                                 -- signed sums of every account of the asset in the tenant, ≤ snapshot
  sanity_flags text[]            -- customer_debit_balance, suspense_aged, unclassified_outflow_aged
  -- generated by the database:
  identity_imbalance numeric(39,0)  -- the sum of the six totals
  identity_ok bool                  -- identity_imbalance = 0
  exception_id null                 -- CHECK: set exactly when identity_ok is false (same tenant)
  created_at
  UNIQUE (run_id, asset_id)
```

Because `diff`, `status`, `identity_imbalance` and `identity_ok` are generated columns, a bug in
the worker cannot store "matched" next to numbers that do not match. A run is `matched` only when
all its items match and all its asset checks hold; sanity flags do not change the status. R2 is
per asset, not per destination, because a customer's liability account is shared by all
destinations ([ledger-and-reconciliation §6.1](ledger-and-reconciliation.md#61-what-it-proves)).
Totals are signed sums of postings (credits are negative), as in
[ledger-and-reconciliation §2](ledger-and-reconciliation.md).

### 4.9 Developer platform

```
api_keys
  id, org_id, environment, name
  prefix text                     -- 'ck_test_' / 'ck_live_' + 8-char public id; 'ck_live_' ⇔ mainnet
  secret_hash bytea               -- HMAC-SHA256(pepper, full_key): exactly 32 bytes
  pepper_version smallint         -- which pepper made the hash (pepper rotation)
  last4 text
  permissions text[]              -- at least one, e.g. {'customers:write','deposits:read'}
  created_by, created_at, last_used_at, expires_at null, revoked_at null, revoked_by null
  UNIQUE (prefix)

webhook_endpoints
  id, org_id, environment, url text  -- https only; plain http allowed on testnet (local development)
  description text
  event_types text[]              -- empty = all
  status ('enabled'|'disabled'|'auto_disabled'|'archived')   -- archived: deleted by the user, kept for history
  secret_ciphertext bytea         -- AES-256-GCM, envelope-encrypted (must be recoverable to sign)
  previous_secret_ciphertext bytea null, previous_secret_expires_at null   -- both or neither
  created_by, created_at, updated_at

outbox_events                     -- immutable; the "events" exposed via API and webhooks (evt_…)
  id, org_id, environment
  type text                       -- 'deposit.credited' …
  event_key text UNIQUE           -- idempotency, e.g. 'deposit.credited:<deposit id>'
  api_version text                -- payload schema version, e.g. '2026-12-15'
  payload jsonb                   -- snapshot of the object at event time; an object, ≤ 64 KB
  endpoint_id null                -- only for 'webhook.ping' (an endpoint's test): delivered to that
                                  -- endpoint alone, never in the event log; tenant-safe FK
  created_at

webhook_fanout_queue              -- events not fanned out yet (P6-T04); short-lived
  event_id PK, org_id, environment  -- tenant-safe FK to outbox_events
  created_at                      -- filled by a trigger on outbox_events in the event's own transaction;
                                  -- the worker deletes the row when it creates the deliveries

webhook_deliveries
  id, org_id, environment, event_id, endpoint_id   -- tenant-safe foreign keys to both
  status ('pending'|'succeeded'|'failed_retrying'|'failed'|'dead')
  attempt_count int, next_attempt_at null, last_attempt_at null
                                  -- CHECK: next_attempt_at set ⇔ pending or failed_retrying
  locked_until null               -- the dispatcher's lease while it sends (0029); cleared when the
                                  -- attempt is recorded, or simply expires if the worker died
                                  -- pending with attempt_count > 0 = retried by hand (P6-T06): the
                                  -- worker never records pending, so the dispatcher gives it one try
  UNIQUE (event_id, endpoint_id)
  INDEX (next_attempt_at) WHERE status IN ('pending','failed_retrying')
  INDEX (org_id, environment, id) WHERE status <> 'succeeded'  -- the status filter (0039)
  INDEX (endpoint_id) WHERE locked_until IS NOT NULL  -- in-flight count per endpoint

webhook_attempts                  -- one row per HTTP attempt
  id, org_id, environment, delivery_id, attempt_number int, attempted_at, duration_ms int
  response_status int null        -- 100–599
  response_body_excerpt text null -- ≤ 2 KB; nulled after 90 days (§6)
  error_code text null            -- 'timeout' | 'dns' | 'ssrf_blocked' | 'tls' | …; this or response_status
  UNIQUE (delivery_id, attempt_number)

idempotency_keys
  org_id, environment, key text, request_fingerprint bytea (32 bytes)
  method ('POST'|'PUT'|'PATCH'|'DELETE'), path text ('/…'), status ('in_progress'|'completed')
  response_status int null, response_body jsonb null   -- both set ⇔ completed
  created_at, expires_at          -- 24 h
  PRIMARY KEY (org_id, environment, key)
```

`failed` is a delivery that got a response that is not worth retrying (a `4xx` other than `408`,
`410`, `429`): it is not retried automatically but can be retried by hand; `dead` comes after the
last scheduled attempt. See [webhooks §5](webhooks.md#5-delivery-policy). Lists are ordered by `id`:
UUIDv7 IDs are time-ordered, so the `(org_id, environment, id)` unique indexes also serve
"newest first".

### 4.10 Audit

```
audit_logs                        -- append-only (immutable trigger, no UPDATE/DELETE grants)
  id, org_id, environment null    -- null: an organization-wide action, visible in both environments
  actor_type ('user'|'api_key'|'system'), actor_id uuid null, actor_label text
  action text                     -- 'api_key.created', 'member.role_changed', …
  target_type text null, target_id uuid null   -- a target ID needs a type
  request_id text null, ip inet null, user_agent text null (≤ 1 KB)
  metadata jsonb (object)         -- never secrets; diff of changed fields where useful
  created_at
  INDEX (org_id, id)
```

### 4.10a Privileges for the tables above

Granted in migrations `0009` and `0011`; the RLS policy of §2 applies to all of them (for `audit_logs` it
also allows `environment IS NULL`).

| Table | `centrava_app` (API) | `centrava_system` (indexer, worker) | `centrava_readonly` |
|---|---|---|---|
| exceptions | SELECT; UPDATE status and resolution columns | SELECT, INSERT; UPDATE status, resolution, details | SELECT |
| exception_events | SELECT, INSERT | SELECT, INSERT | SELECT |
| exception_deposits | SELECT | SELECT, INSERT | SELECT |
| reconciliation_runs | SELECT; INSERT id, org_id, environment, requested_by_type, requested_by, scope (a request, never a result) | SELECT, INSERT; UPDATE snapshot_ledger, status, status_reason, attempts, lease_expires_at, finished_at | SELECT |
| reconciliation_items | SELECT | SELECT, INSERT | SELECT |
| reconciliation_asset_checks | SELECT | SELECT, INSERT | SELECT |
| api_keys | SELECT except `secret_hash`; INSERT; UPDATE name, last_used_at, revocation | none | SELECT except `secret_hash` |
| webhook_endpoints | SELECT except the secret ciphertexts; INSERT; UPDATE (rotation through `rotate_webhook_endpoint_secret()`, which copies the current ciphertext without the API reading it) | SELECT; UPDATE status, updated_at, previous_secret_ciphertext, previous_secret_expires_at (clearing an ended overlap, 0031) | SELECT except the secret ciphertexts |
| outbox_events | SELECT, INSERT | SELECT, INSERT | SELECT |
| webhook_fanout_queue | INSERT (only through the trigger on outbox_events) | SELECT, INSERT, **DELETE**; UPDATE created_at (needed only to lock rows, 0028) | SELECT |
| webhook_deliveries | SELECT; UPDATE status, next_attempt_at (manual retry) | SELECT, INSERT; UPDATE status, attempt_count, next_attempt_at, last_attempt_at, locked_until (lease, 0030) | SELECT |
| webhook_attempts | SELECT | SELECT, INSERT; UPDATE response_body_excerpt (90-day cleanup) | SELECT |
| idempotency_keys | SELECT, INSERT; UPDATE status, response, and request columns and times (reuse of an expired key, 0018) | SELECT, **DELETE** (expired keys) | none |
| audit_logs | SELECT, INSERT | INSERT | none (holds IP addresses) |

`idempotency_keys` and `webhook_fanout_queue` are the only tables here any service may `DELETE`
from: the keys are temporary by design, and a queue row is only a "not fanned out yet" marker whose
event stays in `outbox_events`; neither records anything that happened (the other deletes are Better Auth's sessions, used tokens
and 2FA settings, §4.1). Verifying an API key needs `secret_hash` **before** the tenant is known,
which RLS forbids for the roles above. Migration `0017` therefore lets `centrava_auth` read exactly
the verification columns of `api_keys` (`id, org_id, environment, prefix, secret_hash,
pepper_version, permissions, expires_at, revoked_at`): not the name, creator or `last4`, and no
writes (`findApiKeyByPrefix` in `packages/db/src/access.ts`).

An idempotency key row is inserted and completed inside the request's own transaction
(`sharedTenantTx`, P5-T05), so other transactions only see `completed` rows; `in_progress` exists
only inside that transaction. Until the worker deletes an expired key, the API reuses its row with
`INSERT … ON CONFLICT DO UPDATE … WHERE expires_at <= now()`, which migration `0018` allows by
granting `centrava_app` UPDATE on `request_fingerprint, method, path, created_at, expires_at`
(`packages/db/src/idempotency.ts`).

### 4.11 Jobs

`pg-boss` (the worker's scheduled jobs, P6-T07) keeps its queue in the `pgboss` schema. Migration
`0031` creates the schema and lets `centrava_system` create objects in it (and only there; it
cannot create anything in `public`). pg-boss then creates and upgrades its own tables in it when
the worker starts, so they are owned by `centrava_system`. Our tables never reference it, and the
schema is not part of the migration snapshots.

| Job (UTC cron) | What it does |
|---|---|
| `housekeeping.idempotency-keys` (`7 * * * *`) | deletes idempotency keys past `expires_at` |
| `housekeeping.webhook-previous-secrets` (`*/10 * * * *`) | destroys `previous_secret_ciphertext` once the rotation overlap ended (UPDATE granted in 0031) |
| `housekeeping.webhook-auto-disable` (`37 * * * *`) | disables endpoints failing every attempt for 5 days (webhooks.md §5) |
| `housekeeping.expired-sessions` (`27 2 * * *`) | deletes expired `sessions` and `verifications` (0040) |
| `housekeeping.webhook-excerpts` (`17 3 * * *`) | nulls `response_body_excerpt` of attempts older than 90 days |

Each job is idempotent ("change what is still due"), runs once per occurrence however many workers
run, is retried after a failure, and works in batches of 1,000 rows in short transactions.

## 5. TypeID prefixes

| Prefix | Table | Prefix | Table |
|---|---|---|---|
| `org` | organizations | `dep` | deposits |
| `usr` | users | `out` | outflows |
| `mem` | members | `je` | journal_entries |
| `inv` | invitations | `acct` | ledger_accounts |
| `ast` | assets | `exc` | exceptions |
| `dst` | destinations | `rec` | reconciliation_runs |
| `cus` | customers | `evt` | outbox_events |
| `addr` | deposit_addresses | `we` | webhook_endpoints |
| `cev` | chain_events | `wd` | webhook_deliveries |
| `key` | api_keys | `aud` | audit_logs |

## 6. Data retention (initial policy)

| Data | Retention |
|---|---|
| Ledger, deposits, outflows, chain_events, audit_logs, reconciliation | indefinite (financial records) |
| webhook_attempts response excerpts | 90 days, then excerpt nulled (daily job, §4.11) |
| previous webhook signing secret (after a rotation) | until the overlap ends (≤ 24 h), then the ciphertext is destroyed within 10 minutes |
| idempotency_keys | 24 h (deleted by an hourly job; the API reuses an expired key meanwhile) |
| webhook_fanout_queue | until fanned out (seconds) |
| sessions | 7 days idle, 30 days at most (trigger); expired rows, with their IP address and browser, are deleted by a daily job (§4.11) |
| Testnet epochs | kept, marked as archived epoch |
