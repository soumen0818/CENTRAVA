# @centrava/db

Database access for Centrava: Drizzle schema, SQL migrations, the guarded migration runner and
the tenant transaction helpers (row-level security context).

| | |
|---|---|
| **Status** | Done: foundation (P2-T02), tenant core tables (P2-T03), indexer streams, chain events, replay requests, deposits and outflows (P2-T04), double-entry ledger (P2-T05), exceptions, reconciliation, API keys, webhooks, idempotency keys and the audit log (P2-T06), ledger persistence (P2-T08), development seed and test factories (P2-T09), migration CI job (P2-T10), indexer stream manager: leases and supervisor (P4-T01), ingest TX1 (P4-T02), stream halts and the platform organization (P4-T03), destination watch set (P4-T04), Stage 2 processor TX2 (P4-T05), poison events (P4-T06), replay service with divergence detection (P4-T07), monitoring snapshot (P4-T08), pipeline property test (P4-T09), crash-injection suite (P4-T10), `@centrava/db/testing` test database helper for other packages' tests (P4-T11), API reads for the operations resources and the `pnpm db:resume-stream` operator command (P5-T11), member management (P5-T12), reconciliation runs: claims, comparison and marks (P8-T02), and API reads (P8-T03), collective exceptions for floods and notices to affected organizations (P8-T04) ([plan](../../docs/plan/implementation-plan.md)). |
| **May import** | core, ledger (types only) ([module boundaries](../../docs/engineering/repository-structure.md#2-module-boundaries-enforced-by-dependency-cruiser-in-ci)) |
| **Visibility** | internal (`private: true`) |

## What it provides

| Export | For | Notes |
|---|---|---|
| `createAppDatabase(options)` → `{ tenantTx, sharedTenantTx, ping, close }` | api | Connects as `centrava_app`. Every query runs inside `tenantTx`, under row-level security. Inside `sharedTenantTx`, `tenantTx` calls for the same tenant join one transaction as savepoints (sequential calls only). |
| `createSystemDatabase(options)` → `{ systemTx, ping, close }` | indexer, worker | Connects as `centrava_system` (`BYPASSRLS`), for processing that spans all tenants. |
| `createAuthDatabase(options)` → `{ drizzle, ping, close }` | api (authentication only) | Connects as `centrava_auth`, for Better Auth's Drizzle adapter and API key verification (`findApiKeyByPrefix`). That role reaches only the identity tables (users, sessions, accounts, verifications, two_factors, organizations, members, invitations) and the verification columns of `api_keys`. Never use it for anything else. |
| `findApiKeyByPrefix`, `loadMemberRole`, `loadOrganizationSwitches` | api (`PrincipalResolver`) | The queries behind principal resolution (`src/access.ts`): the first on the auth database, the other two inside `tenantTx`. |
| `lockIdempotencyKey`, `claimIdempotencyKey`, `completeIdempotencyKey` | api (`IdempotencyService`) | `Idempotency-Key` storage (`src/idempotency.ts`): a transaction-level advisory lock per key, then claim (new, expired → reused, or seen with its fingerprint and stored response) and complete, all in the request's transaction. |
| `loadUserForAudit` | api (`AuditService`) | A user's email and organizations, read as centrava_auth, for account-level audit entries (`src/access.ts`). |
| `insertApiKey`, `listApiKeys`, `findApiKey`, `revokeApiKey`, `recordApiKeyUse`, `insertAuditLog` | api (`ApiKeysService`, `ApiKeyUsageRecorder`) | API key management inside `tenantTx` (`src/api-keys.ts`). Results never include `secret_hash`; revoking is idempotent and reports whether this call changed the row. |
| `loadOrganization`, `listAssets`, `findAsset`, `insertDestination`, `listDestinations`, `findDestination`, `updateDestination`, `allowDestinationAsset`, `disallowDestinationAsset`, `requestDestinationCatchUpReplay` | api (`DestinationsService`) | Organization, asset catalogue and destinations inside `tenantTx` (`src/destinations.ts`); the catch-up replay runs through a `SECURITY DEFINER` function (migration 0019). `AppDatabase.afterCommit(fn)` runs work after the shared transaction commits. |
| `insertCustomer`, `listCustomers`, `findCustomer`, `loadCustomers`, `updateCustomer`, `insertDepositAddress`, `findActiveDepositAddress`, `listDepositAddresses`, `findDepositAddress`, `disableDepositAddress` | api (`CustomersService`, `DepositAddressesService`) | Customers and deposit addresses (`src/customers.ts`); inserts use `ON CONFLICT DO NOTHING`, so a taken `external_ref` or routing ID never aborts the transaction. |
| `listDeposits`, `findDeposit`, `listOutflows`, `findOutflow`, `depositStatus`, `loadMovementEvidence` | api (`MovementsService`) | Read-only deposits and outflows with filters (`src/movements.ts`). Keyset pages on the UUIDv7 ID (`id < cursor ORDER BY id DESC`) stay stable while rows arrive. Evidence comes through `movement_evidence()` (migration 0021): only events behind the tenant's own movements. |
| `listJournalEntries`, `findJournalEntry`, `loadJournalEntries`, `customerBalances`, `destinationBalances` | api (`LedgerService`) | Journal entries with their postings (one query per page), and balances summed from postings at request time, optionally as of a ledger (`src/ledger-reads.ts`). Raw sums: the API flips credit-normal accounts. |
| `listExceptions`, `findException`, `loadExceptionTrails`, `setExceptionStatus`, `appendExceptionEvent`, `exceptionSubject`, `EXCEPTION_SUBJECT_PREFIXES` | api (`ExceptionsService`), indexer | Exceptions and their trail inside `tenantTx` (`src/exceptions.ts`). `exceptionSubject` maps a stored subject to its public ID (`dep_`, `out_`, `cev_`), shared by the API and the processor's `exception.opened` snapshot so both are equal. |
| `listEvents`, `findEvent`, `insertEvent` | api (`EventsController`, `ExceptionsService`) | The tenant's outbox events (`src/events.ts`): the event log, and events the API itself emits (`exception.resolved`). |
| `readIndexerStatus(tx, network)` | api (`IndexerStatusController`) | Network-wide aggregate of the watched streams through `indexer_status()` (migration 0022, SECURITY DEFINER): count, worst status, lowest cursor, pending events. No stream or address is returned. |
| `resumeStream(system, options)` | `pnpm db:resume-stream` | Operator action: sets a `halted_gap`, `halted_error` or `paused` live stream back to `running` from its cursor, with an `indexer.stream_resumed` audit row (platform organization). Refuses `halted_reset`, running streams and an empty reason. |
| `listMembers`, `findMember`, `findMemberByEmail`, `countOwners`, `lockOrganizationMembers`, `setMemberRole`, `deleteMember`, `isLastOwnerViolation`, `listInvitations`, `findInvitation`, `insertInvitation`, `cancelInvitation`, `cancelExpiredInvitations`, `countOpenInvitations`, `updateOrganizationSettings`, `loadMemberRoleAsAuth` | api (`MembersService`, invitation hooks) | Member management inside `tenantTx` (`src/members.ts`). Names and emails come through `organization_members()` (migration 0024, SECURITY DEFINER); the `members_keep_an_owner` trigger refuses to leave an organization without an owner (`isLastOwnerViolation` recognises it). One pending invitation per address (migration 0023). |
| `runMigrations(url)`, `checkMigrationFolder()`, `MigrationError`, `MIGRATIONS_FOLDER` | `pnpm db:migrate` | See [Migrations](#migrations). |
| `schema` | everyone | Drizzle table and enum definitions. |
| `postJournalEntry(tx, tenant, draft)` → `{ entryId, accountIds }` | indexer, worker | Stores a draft from `@centrava/ledger`; see [Ledger](#ledger). Needs `systemTx`. |
| `balanceOf(tx, tenant, account, assetId, asOfLedger?)` | everyone | Signed balance (debit +, credit −); 0 for an account never posted to. |
| `loadJournalEntry(tx, tenant, entryId)` | worker | A stored entry with its postings, e.g. for `buildReversal`. |
| `seedDemo(ownerUrl)`, `DEMO_ORGANIZATION`, `SeedError` | `pnpm db:seed` | See [Seed](#seed-local-development). |
| `currentNetworkEpoch`, `loadLiveStreams`, `ensureLiveStream` | indexer | Stream rows of a network; `ensureLiveStream` is safe under concurrency. |
| `StreamLease.tryAcquire(streamId, options)`, `streamLockKey`, `StreamLease.tryAcquireKey(label, key, options)`, `advisoryLockKey(name)` | indexer | One ingester per stream: a session advisory lock on its own connection, checked every 5 s; `onLost` fires when it ends. |
| `storePage(db, stream, expectedCursor, page)` | indexer | TX1: insert raw events (`ON CONFLICT DO NOTHING`) and move the cursor optimistically, plus `pg_notify('chain_events')`, in one transaction; `stored`, `cursor_moved` or `not_running`. |
| `readStreamPosition`, `CHAIN_EVENTS_CHANNEL` | indexer | A stream's stored cursor and status; the NOTIFY channel. |
| `assignDestinations(db, network, epoch)`, `loadStreamWatches`, `applyCatchUp`, `DESTINATIONS_PER_STREAM` | indexer | The watch set: each destination assigned to one stream once (five per stream, under an advisory lock); catch-up rewinds the cursor and marks watches `watching` in one transaction. |
| `haltStream(db, stream, expectedCursor, request)` | indexer | Sets `halted_gap` / `halted_reset` and opens a critical platform exception (with its trail), in one transaction; one open exception per stream and reason. Each organization with a destination on the stream gets a notice of its own; `resumeStream` notes the resume on both. |
| `latestStoredEvent(db, stream)`, `PLATFORM_ORGANIZATION_ID` | indexer | The stream's newest stored event (same-chain check); the organization that owns platform exceptions (migration 0012). |
| `processNextEvent(db, key, decoder)`, `processPendingEvents(db, key, decoder, options)` | indexer | TX2: claim the oldest pending event (`FOR UPDATE SKIP LOCKED`), decode it with the decoder passed in, write deposits / outflows / journal entries / exceptions / outbox events and the event's status in one transaction. Poison events are set aside after `DEFAULT_MAX_ATTEMPTS` (5). See [indexer-and-processing §2](../../docs/architecture/indexer-and-processing.md#stage-2--process-tx2). |
| types `EventDecoder`, `DecodeOutcome`, `TokenMovement`, `RawStoredEvent`; `OUTBOX_API_VERSION`, `isTransient` | indexer | The decoder contract (structurally `@centrava/stellar`'s); which errors are not an event's fault. |
| `openException(tx, exception)` | indexer, worker | Opens an exception with its `opened` trail row, or updates the open one with the same dedupe key. |
| `openOrCollectException(tx, exception, collective)` | indexer (internal) | For exceptions outsiders can cause at will: opens and announces the first `MAX_SEPARATE_EXCEPTIONS` (20) per destination and type, then collects the rest in one, linking deposits in `exception_deposits`. |
| `NotificationListener.connect(options)` | indexer | `LISTEN` on a connection of its own (the processor's wake-up); reports a dropped connection once. |
| `StreamSupervisor` | indexer | Leases free running streams every 10 s and runs a worker per held stream; standby takeover, halted streams skipped, cool-down after a failed worker. See [indexer-and-processing §3](../../docs/architecture/indexer-and-processing.md#3-concurrency). |
| types `TenantPrincipal`, `Environment`, `Tx`, `Database`, `PoolOptions`; `ENVIRONMENTS` | everyone | |

Pool defaults: 10 connections, `statement_timeout` 30 s, `idle_in_transaction_session_timeout`
60 s, connect timeout 10 s. Pass `applicationName` so connections are recognisable in
`pg_stat_activity`.

## Ledger

```ts
import { buildDepositCredit } from "@centrava/ledger";
import { postJournalEntry } from "@centrava/db";

await db.systemTx(async (tx) => {
  // … insert the deposit first: a replayed event stops at its unique key …
  await postJournalEntry(tx, tenant, buildDepositCredit({ depositId, destinationId, customerId, assetId, amount, ledgerSeq }));
});
```

- The draft is checked again before anything is written (`assertBalanced`; a reversal is
  compared with the stored original), and the database checks balance at `COMMIT`.
- Accounts are created at their first posting. Rows are inserted in sorted order with
  `ON CONFLICT DO NOTHING`, so parallel transactions creating the same accounts wait for each
  other instead of deadlocking (V37). A test runs transfers in both directions between new vaults
  at once to prove it.
- A second entry for the same chain event, or a second reversal, throws
  `DomainError("conflict")`; the transaction must then be rolled back.

## Seed (local development)

`pnpm db:seed` (after `pnpm db:migrate`) adds **"Demo organization (sample data)"** on testnet: a
sample vault (not deployed), testnet XLM on its allow-list, three sample customers (Alice, Bob,
Carol) and their W deposit addresses. Native XLM for `stellar:testnet` and `stellar:local` is
added to the asset catalogue. Everything is labelled "sample data".

- **Idempotent:** fixed IDs and `ON CONFLICT DO NOTHING`; a second run reports "nothing changed".
- **Refused** when `NODE_ENV=production`, and when another organization already uses the demo slug.
- Runs as the owner role (`DATABASE_URL_MIGRATE`), because only migrations and seeds may add to
  the asset catalogue.
- **No deposits or ledger entries:** they need real chain evidence. Send real transactions on the
  local network once the indexer runs (P4).

## Tenant transactions

```ts
import { createAppDatabase } from "@centrava/db";

const db = createAppDatabase({ url: env.DATABASE_URL_APP, applicationName: "centrava-api" });

// principal comes from the authenticated API key or session, never from the request body
const rows = await db.tenantTx({ orgId, environment: "testnet" }, async (tx) => {
  return tx.select().from(customers); // only this org's testnet rows are visible
});
```

How it works: `tenantTx` opens a transaction and first runs
`set_config('app.org_id', …, true), set_config('app.environment', …, true)`. `true` means
*transaction-local*: the values disappear at `COMMIT` or `ROLLBACK`, so they can never leak to the
next request that reuses the pooled connection. Every tenant table has a policy comparing its
`org_id` and `environment` with `app_current_org_id()` and `app_current_environment()`. Those
functions **raise an error when no context is set**, so a query outside `tenantTx` fails instead
of returning rows (*fail closed*). `FORCE ROW LEVEL SECURITY` applies the policy to the table
owner too. Details: [data model §2](../../docs/architecture/data-model.md#2-database-roles-and-rls).

Rules:
- The API uses `tenantTx` for **every** query. A row from another tenant is invisible, so the API
  answers 404 for foreign IDs.
- `systemTx` is only for the indexer and worker. Code in it must filter by tenant itself.
- Keep transactions short: no network calls (Stellar RPC, webhooks) inside them.

### Never log a raw query error

Drizzle wraps driver errors in `DrizzleQueryError`, and **its message contains the SQL and every
parameter value** (verification log V30). Parameters can be customer data or secrets. Do not log
the error, put it in an API response or rethrow it as text. Use the original PostgreSQL error in
`error.cause` (for example `cause.code === "23505"` for a unique violation, `"42501"` for a
row-level-security or permission failure) and map that to a `DomainError`.

## Migrations

Migrations are plain SQL files in [`migrations/`](migrations), applied in order and recorded in
`drizzle.__drizzle_migrations`.

| Command (from the repository root) | What it does |
|---|---|
| `pnpm db:migrate` | builds this package, then applies new migrations using `DATABASE_URL_MIGRATE` (safe to re-run) |
| `pnpm db:generate` | after editing `src/schema/*`: writes a migration with the SQL Drizzle derives from the schema |
| `pnpm db:new-migration --name=<what-it-does>` | an empty migration for SQL Drizzle cannot express: functions, RLS policies, triggers, grants |

Rules:
- **Never edit or delete a migration that has been applied anywhere.** Fix mistakes with a new
  migration. The runner refuses to run if an applied file has changed.
- CI's `migrations` job (`scripts/check-migrations.sh`) applies every migration to a fresh
  database, fails if `src/schema` has changes with no migration, and upgrades a seeded database
  of the previous version (pull request base, latest release or previous commit). The upgraded
  schema must equal the fresh one, and an edited migration fails the upgrade.
- Always read the generated SQL before committing it.
- Separate statements in custom migrations with `--> statement-breakpoint`.
- Each new table gets explicit `GRANT`s to the roles that need it (no default privileges), and
  every tenant table gets `ENABLE` + `FORCE ROW LEVEL SECURITY` and a policy, in a custom
  migration committed together with the generated one. A test fails if a table has no policy.
- `ADD FOREIGN KEY` to a table with `FORCE ROW LEVEL SECURITY` fails with "tenant context is not
  set", because PostgreSQL checks the rows as the owner. In that migration, set the referenced
  tables to `NO FORCE` first and back to `FORCE` at the end (see `0004`; V33). The migration is
  one transaction, so nobody sees the gap, and a test fails if `FORCE` is not restored.
- Check the order of generated statements: drizzle-kit adds unique constraints on existing tables
  **after** the foreign keys that need them (V33). Move them up by hand.
- A `CHECK` passes when its expression is NULL. On a nullable column write
  `coalesce(col, '') ~ '…'` or `col IS NOT NULL AND …`, never a bare `col ~ '…'` (V36).
- Grant `INSERT` on whole tables: Drizzle lists every column in an insert, so column-level
  `INSERT` grants do not work (V35). Restrict `SELECT` and `UPDATE` per column instead.
- Grant `UPDATE` per column, only for columns a service must change. Grant `DELETE` only with a
  written reason.
- Foreign keys between tenant tables include `org_id` and `environment`, because PostgreSQL does
  not apply RLS to foreign-key checks ([data model §4.3](../../docs/architecture/data-model.md#43-customers-and-deposit-addresses)).

Why our own runner: Drizzle's built-in migrator decides what to apply only by timestamp, never
checks whether applied files changed, and takes no lock (verification log V29). `runMigrations`
wraps it with:
1. a PostgreSQL advisory lock, so two deployments cannot migrate at the same time;
2. a check that the hashes already in the database match the first files on disk (catches an
   edited migration, or a database that is ahead of the code);
3. a check that journal timestamps strictly increase (catches merge mistakes that would make a
   migration be skipped silently);
4. a final check that the database records exactly the files on disk.

All pending migrations run in one transaction: if one fails, none is applied.

## Database roles

The roles are created **before** the first migration, outside migrations, because their
attributes need superuser rights the migration role must not have. Their names are fixed: the
migrations grant privileges to them by name.

| Role | Attributes | Used by |
|---|---|---|
| `centrava_owner` | `LOGIN`, owns the database | migrations only |
| `centrava_app` | `LOGIN NOINHERIT` | api (subject to RLS) |
| `centrava_system` | `LOGIN NOINHERIT BYPASSRLS` | indexer, worker |
| `centrava_auth` | `LOGIN NOINHERIT BYPASSRLS` | api, authentication only (identity tables, API key verification columns) |
| `centrava_readonly` | `NOLOGIN` (group role) | grant to a person's own login for read-only access |

Locally, [`infra/compose/postgres/create-roles.sh`](../../infra/compose/postgres/create-roles.sh)
does this on the container's first start. For any other server, an administrator runs the
equivalent once, as a superuser (or a cloud "admin" role that can create roles), with real
passwords from a secret manager:

```sql
CREATE ROLE centrava_owner  LOGIN PASSWORD '<owner password>';
CREATE ROLE centrava_app    LOGIN NOINHERIT PASSWORD '<app password>';
CREATE ROLE centrava_system LOGIN NOINHERIT BYPASSRLS PASSWORD '<system password>';
CREATE ROLE centrava_auth   LOGIN NOINHERIT BYPASSRLS PASSWORD '<auth password>';
CREATE ROLE centrava_readonly NOLOGIN;
CREATE DATABASE centrava OWNER centrava_owner;
REVOKE ALL ON DATABASE centrava FROM PUBLIC;
GRANT CONNECT ON DATABASE centrava TO centrava_app, centrava_system, centrava_auth, centrava_readonly;
```

Then run `pnpm db:migrate` with `DATABASE_URL_MIGRATE` pointing at `centrava_owner`. None of the
service roles is a superuser, and only `centrava_owner` can change the schema.

## Tests

| Command | What it does |
|---|---|
| `pnpm test` | unit tests (no database) |
| `pnpm test:integration` | starts a throw-away PostgreSQL 18 in Docker (same pinned image and role script as local development), then tests migrations, roles and row-level security |

The integration tests need Docker and do not touch your development database.

## Scripts

| Command | What it does |
|---|---|
| `pnpm build` | compiles `src/` to `dist/` (ESM + type declarations) |
| `pnpm typecheck` | type-checks sources and tests |
| `pnpm migrate` | applies migrations from `dist/` (the root `pnpm db:migrate` builds first) |
| `pnpm seed` | adds the demo organization from `dist/` (the root `pnpm db:seed` builds first) |
