# Architecture Overview

> **Status:** Proposed (Phase 0 validates the Stellar assumptions) · **Updated:** 2026-12-15
> **Related ADRs:** 0002, 0003, 0005, 0006, 0007, 0008, 0010, 0011

## 1. Architectural drivers

Ordered by priority. They come from the product principles.

1. **Financial correctness.** Exactly-once business effect, no lost events, no floats, immutable
   ledger.
2. **Evidence and auditability.** Every state change traces to chain evidence or an audited
   actor.
3. **Tenant and environment isolation.** No data leaks between organizations or between testnet
   and mainnet.
4. **Recoverability.** Every process can crash at any instruction and restart safely.
5. **Self-hostability.** Plain PostgreSQL and Docker. No proprietary cloud dependency.
6. **Protocol evolution.** New CAPs, SDK versions and routing strategies are added without
   breaking old decoding.

## 2. System context (C4 level 1)

```mermaid
flowchart LR
    dev([Developer / Integrator])
    ops([Operator / Finance])
    admin([Workspace Admin])
    payer([End customer<br/>wallet / exchange])
    app[Business application<br/>merchant backend]

    subgraph centrava[Centrava]
      sys[Centrava platform]
    end

    stellar[(Stellar network<br/>via RPC providers)]
    vault[[Business-owned destination<br/>vault contract C… / account G…]]

    dev -- API keys, docs, SDK --> sys
    ops -- dashboard --> sys
    admin -- dashboard --> sys
    app -- REST API /v1 --> sys
    sys -- signed webhooks --> app
    payer -- SAC transfer to W… / payment to M… or G…+memo --> vault
    vault -. lives on .- stellar
    sys -- getEvents / getLedgerEntries / simulate --> stellar
```

**Key boundary:** Centrava *reads* the chain. It never signs transactions that move funds
(ADR-0003, non-custodial). The one thing it signs is a test deposit: play money from an account made for that
payment, on test networks only (ADR-0021).

## 3. Containers (C4 level 2)

```mermaid
flowchart TB
    subgraph clients[Clients]
      browser[Browser]
      merchant[Merchant backend]
    end

    subgraph edge[Edge]
      web[apps/web<br/>Next.js dashboard]
      docs[apps/docs<br/>Fumadocs site + API reference]
    end

    subgraph core[Core services]
      api[apps/api<br/>NestJS REST API + auth]
      indexer[apps/indexer<br/>ingest + process stages]
      worker[apps/worker<br/>webhooks, reconciliation, housekeeping]
    end

    pg[(PostgreSQL 17+<br/>system of record + job queue)]
    rpc[(Stellar RPC<br/>testnet / mainnet)]

    browser --> web
    web -- same-origin /api proxy --> api
    merchant -- Bearer API key --> api
    api --> pg
    indexer --> pg
    indexer --> rpc
    worker --> pg
    worker --> rpc
    worker -- HTTPS POST, Standard Webhooks --> merchant
```

| Container | Responsibility | Scales by | Must never |
|---|---|---|---|
| **web** | Dashboard UI; talks only to the API through a same-origin proxy | stateless replicas | hold secrets or service credentials; talk to the DB |
| **docs** | Public docs, guides, OpenAPI reference | static / CDN | — |
| **api** | AuthN/AuthZ, tenant scoping, CRUD, queries, API keys, webhook config, manual operations | stateless replicas | mark a deposit credited (only the indexer does) |
| **indexer** | Read chain → raw events + cursor → deposits/outflows → ledger postings → outbox | **one active instance per network stream** (leader lease) | advance the cursor without committing the data |
| **worker** | Deliver webhooks from the outbox, run reconciliation, prune and expire data | replicas (jobs claimed with `SKIP LOCKED`) | create new event IDs on retry |
| **PostgreSQL** | All state, ledger, audit, cursors, outbox, job queue | vertical, then read replicas | — |

**Why three processes (spec §6.2)?** Failure isolation and different scaling profiles. A slow
merchant endpoint must never delay ingestion. An RPC outage must never stop the dashboard. All
three share code through `packages/*`, and each is deployed as its own container.

## 4. Logical modules (inside the TypeScript code)

```mermaid
flowchart LR
    subgraph packages
      core[core<br/>ids, money, errors, result]
      stellar[stellar<br/>strkey codec, event decoders, ChainSource]
      ledger[ledger<br/>double-entry domain, invariants]
      db[db<br/>Drizzle schema, migrations, tx helpers, RLS]
      schemas[schemas<br/>Zod API contracts → OpenAPI]
      obs[observability<br/>logger, metrics, tracing]
    end
    api --> schemas & db & ledger & core & obs & stellar
    indexer --> stellar & db & ledger & core & obs
    worker --> db & core & obs & stellar
    sdk[sdk<br/>public, standalone] -.generated types.-> schemas
```

Dependency rule: `apps → packages`, never the reverse. `core` depends on nothing internal.
`ledger` is **pure domain logic** with no I/O, so it can be tested exhaustively. Boundaries are
enforced by lint rules (see `engineering/repository-structure.md`).

## 5. The deposit lifecycle (happy path)

```mermaid
sequenceDiagram
    autonumber
    participant M as Merchant backend
    participant API as Centrava API
    participant DB as PostgreSQL
    participant P as Payer wallet
    participant S as Stellar
    participant IDX as Indexer
    participant W as Worker

    M->>API: POST /v1/customers {external_ref}
    API->>DB: insert customer
    M->>API: POST /v1/deposit-addresses {customer, destination} + Idempotency-Key
    API->>DB: allocate random routing_id (unique per destination)
    API-->>M: { address: "W…", routing_id, strategy }
    P->>S: SAC.transfer(from, to=W…, amount)
    S-->>S: ledger closes (final)
    loop every poll
      IDX->>S: getEvents(cursor, filters)
      IDX->>DB: TX1: insert chain_events + advance cursor
    end
    IDX->>DB: TX2: decode → validate → insert deposit (unique event key)<br/>→ journal entry (vault_holdings ↔ customer_liability)<br/>→ outbox event deposit.credited → mark chain_event processed
    W->>DB: claim outbox event (SKIP LOCKED)
    W->>M: POST webhook (webhook-id / timestamp / signature)
    M-->>W: 2xx
    W->>DB: record delivery attempt (succeeded)
    M->>API: GET /v1/deposits/{id} (authoritative fetch)
```

The two-transaction split (TX1 ingest, TX2 process) is the core reliability idea. Details are in
[`indexer-and-processing.md`](indexer-and-processing.md).

## 6. Trust boundaries

| Boundary | Trusted side | Untrusted side | Controls |
|---|---|---|---|
| Internet → web/api | api | browser, merchant, attackers | TLS, auth (session cookie / API key), CSRF protection, rate limits, input validation (Zod), RBAC, RLS |
| api/indexer → RPC provider | our code | RPC responses (could be wrong, stale, or malicious) | validate network passphrase, contract IDs, event shape; cross-check `getHealth`; MAY verify against a second provider for mainnet (Phase 12) |
| worker → merchant URLs | worker | arbitrary user-supplied URLs | SSRF guard (block private/link-local/metadata IPs after DNS resolution), timeouts, response size cap, no redirects |
| Business destination | business keys | — | Centrava has no keys. The vault template is open source and reviewed. |
| DB | services with least-privilege roles | — | separate DB roles per service; RLS; no superuser at runtime |

Per spec §6.3: **the blockchain is the source of evidence**, the database is the source of
application state, and **webhooks are notifications, not truth**. Merchants should fetch the
deposit from the API before irreversible actions.

## 7. Multi-tenancy and environments

- Every tenant-owned row carries `org_id` **and** `environment` (`testnet` | `mainnet`).
- Ingestion is **global per network**: one indexer stream per network watches *all* registered
  destinations of that network. Raw chain events are not tenant data until matched to a
  destination. The processor then assigns `org_id`.
- API keys are bound to one org and one environment. Dashboard sessions pick an environment
  through the environment switcher, and every request carries it explicitly.
- RLS policies use `current_setting('app.org_id')` and `current_setting('app.environment')`.
  These are set per transaction by a database helper. Service-level checks remain the primary
  control.

## 8. Failure modes and responses (summary)

| Failure | Effect | Response |
|---|---|---|
| RPC down or slow | ingestion pauses | exponential backoff; lag metric + alert; resume from cursor |
| RPC retention exceeded | possible missed events | halt stream, critical exception, backfill runbook (never skip) |
| Indexer crash mid-batch | partial work | TX1 and TX2 are atomic; restart resumes safely |
| Two indexer instances | double processing risk | Postgres advisory-lock lease per stream; unique constraints as the final guard |
| DB down | all writes pause | processes retry with backoff; health endpoints go unhealthy |
| Merchant endpoint down | webhooks pile up | retries for ~3 days, then dead-letter + exception; manual retry |
| Bug in decoder | wrong or missed attribution | raw events are retained → fix decoder (new version) → replay safely |

## 9. What is deliberately *not* in the architecture (yet)

Redis, Kafka, microservices beyond the three processes, GraphQL, event sourcing frameworks,
Kubernetes, multi-region. Each adds operational weight that the MVP does not need. The module
and process boundaries keep these options open (spec §12.2).
