# Observability and Runbooks

> **Status:** built (P10-T05) except detailed traces, errors and uptime checks · **Related:** indexer-and-processing §8 (metrics), spec §16.1.6

## 1. Signals

| Signal | Tool | Standard |
|---|---|---|
| Logs | Pino → stdout (JSON) → platform log store | every line: `time`, `level`, `service`, `msg`, `err`; every line of a request also `requestId`, `traceId`, `clientIp`, `orgId`, `environment`, `actor` once known |
| Metrics | prom-client → `/metrics` (internal port) → Prometheus-compatible backend | names `centrava_*`, low-cardinality labels (never `org_id` on high-volume metrics) |
| Traces | OpenTelemetry → OTLP collector (optional) | one span per API request, named by its route template, sent when `OTEL_EXPORTER_OTLP_ENDPOINT` is set. The trace ID comes from the caller's `traceparent` or is new; it is in the logs and in the answer even without a collector. Not yet: spans of database queries, the indexer and the worker |
| Errors | Sentry (optional) | scrubbed, sampled |
| Uptime | `ALERT_HEARTBEAT_URL` (a dead man's switch); external HTTP checks on `/readyz` + public status page (Beta) | |

**Log levels:** `error` = needs human attention; `warn` = degraded but self-healing; `info` =
lifecycle and business events (deposit credited: IDs only, never secrets or full payloads);
`debug` = off in production.

**Redaction paths (Pino):** `req.headers.authorization`, `req.headers.cookie`, `*.secret`,
`*.password`, `*.api_key`, `*.token`, `webhook.secret*`, `res.headers["set-cookie"]`.

## 2. Service level objectives (internal targets, not customer SLAs)

| SLO | Target (testnet MVP) |
|---|---|
| API availability (non-5xx) | 99.5 % monthly |
| Ingest freshness: lag < 60 ledgers | 99 % of minutes |
| Deposit credited within 30 s of ledger close (`centrava_deposit_credit_delay_seconds`) | 99 % |
| Webhook first attempt within 10 s of credit | 99 % |
| Reconciliation runs with `matched` (no real discrepancy) | 100 % |

We do **not** publish these as an SLA (spec §16.4).

## 3. Alerts

| Alert | Condition | Severity |
|---|---|---|
| IndexerStreamHalted | `max by (network, stream, status) (centrava_stream_status{status=~"halted_.*"}) == 1` | **page** |
| IndexerLagHigh | `max by (network, stream) (centrava_indexer_lag_ledgers) > 60` for 5 min | page |
| IndexerDependencyDown | `max by (network, dependency) (centrava_indexer_dependency_up) == 0` for 2 min (RB-02). Lag is unknown while the RPC is down, so IndexerLagHigh cannot see it | page |
| RetentionHeadroomLow | `min by (network, stream) (centrava_indexer_retention_headroom_ledgers) < 17280` (~1 day) | page |
| IndexerNoProcessor | `sum by (network) (centrava_indexer_leases_held{lease="processor"}) == 0` for 2 min | page |
| ProcessorBacklog | `max by (network) (centrava_processor_pending_events) > 1000` for 10 min | ticket |
| ProcessorFailures | `sum(increase(centrava_processor_events_total{result="failed"}[10m])) > 0` | ticket (page if > 10) |
| ReplayDivergence | `sum(increase(centrava_processor_replay_divergences_total[1h])) > 0` | ticket |
| RpcSlow | p95 of `centrava_rpc_request_duration_seconds` > 5 s for 10 min | ticket |
| ReconciliationDiscrepancy | `sum(increase(centrava_reconciliation_runs_total{result="discrepancy"}[10m])) > 0` (RB-04) | page |
| ReconciliationNotChecking | `sum(increase(centrava_reconciliation_runs_total{result=~"incomplete\|failed"}[1h])) > 0` (nothing was compared; RB-04) or `sum(increase(centrava_reconciliation_errors_total[10m])) > 0` | ticket |
| WebhookFanOutStuck | `max(centrava_webhook_fanout_oldest_age_seconds) > 60` for 5 min (no worker is fanning out: deliveries are not being created; RB-09) | page |
| WebhookFanOutFailures | `sum(increase(centrava_webhook_fanout_failures_total[10m])) > 0` (RB-09) | ticket |
| WebhookFailureRate | `sum(rate(centrava_webhook_delivery_attempts_total{result!="succeeded"}[15m])) / sum(rate(centrava_webhook_delivery_attempts_total[15m])) > 0.5` for 15 min (all organizations together: one broken receiver alone rarely trips it; RB-10) | ticket |
| WebhookDispatchFailures | `sum(increase(centrava_webhook_dispatch_claim_failures_total[10m]) + increase(centrava_webhook_delivery_record_failures_total[10m])) > 0` (the worker cannot claim or record deliveries; RB-10) | ticket |
| HousekeepingFailing | `sum by (job_name) (increase(centrava_housekeeping_runs_total{result="failed"}[2h])) > 0` and no `completed` run of that job in 3 h (RB-11) | ticket |
| API5xxRate | > 2 % of the answers for 5 min, without health checks (RB-13) | page |
| DBConnectionsSaturated | `centrava_db_pool_busy_connections / centrava_db_pool_max_connections > 0.85` for 10 min (RB-13) | ticket |
| ServiceDown | `min by (job) (up) == 0` for 2 min: Prometheus cannot read the service (RB-12) | page |
| ApiSlow | p95 of `centrava_http_request_duration_seconds` > 2 s for 10 min, without health checks and test deposits (RB-13) | ticket |
| DepositsCreditedLate | p95 of `centrava_deposit_credit_delay_seconds` > 30 s for 10 min (RB-02) | ticket |
| DiskAlmostFull | `centrava_disk_free_bytes / centrava_disk_size_bytes < 0.10` for 10 min (RB-15) | page |
| BackupMissing | `centrava_backup_last_success_timestamp_seconds` older than 26 h, or absent (RB-15) | page |
| Watchdog | always on; sent to `ALERT_HEARTBEAT_URL`, whose silence means that alerting itself is down | heartbeat |

The rules are [`infra/monitoring/alerts.yml`](../../infra/monitoring/alerts.yml), and `alerts.test.yml` proves for each
that it fires when it should. `pnpm monitoring:check` (CI) fails when an alert uses a metric that nothing
measures, when this table and the rules differ, or when a runbook is missing. Every alert links to its
runbook section below.

**Where they go.** The self-hosted setup runs Prometheus, Alertmanager and Grafana. `page` is sent within
30 seconds and repeated every 4 hours, `ticket` after 5 minutes and once a day, by email (`ALERT_EMAIL_TO`)
or webhook. When the cause is known, its consequences are not sent: with the indexer down, there is no
second message about lag. Alerts about something that happened (`once`, such as a discrepancy) are never
followed by "Resolved", because only a person can resolve them.

**Dashboards** (Grafana, folder Centrava): Overview, Indexer and processor, Webhooks and reconciliation, API and
database. They are made by [`scripts/monitoring-dashboards.ts`](../../scripts/monitoring-dashboards.ts)
(`pnpm monitoring:dashboards`), not in the browser. "No data" is grey, never green.

## 4. Runbooks

Each runbook: **Symptoms → Impact → Diagnosis → Mitigation → Resolution → Follow-up.**

### RB-01 Indexer stream halted: retention gap
- **Symptoms:** `halted_gap`; critical exception `indexer_gap`.
- **Impact:** deposits after the cursor are not being recorded; risk of permanent miss if not
  backfilled.
- **Diagnosis:** compare `cursor_ledger` with RPC `getHealth().oldestLedger`. Check how long the
  indexer was down and why.
- **Mitigation:** do **not** move the cursor forward. Try an RPC provider with longer retention
  for the missing range.
- **Resolution:** run a backfill stream for `[cursor_ledger, oldestLedger]` (Beta tooling; MVP:
  manual via archive provider) → `pnpm db:resume-stream` (audited; keeps the cursor) → reconcile
  affected destinations → resolve the exception with notes. `GET /v1/indexer/status` shows
  tenants `halted` with `halt_reason: "gap"` until the stream runs again.
- **Follow-up:** post-incident review; check headroom alerts fired as expected.

### RB-02 Indexer lag high, or a dependency down
`IndexerDependencyDown` names what cannot be reached. `rpc`: check the provider's status, add or
switch to a fallback in `STELLAR_RPC_URLS`. `database`: check the server and its connection limit.
The indexer retries by itself and catches up without losing a ledger, as long as the outage ends
before the retention window does (RetentionHeadroomLow, RB-01).

Lag high while both are up:
Check RPC latency and error metrics → switch to the fallback RPC URL → check DB contention
(`pg_stat_activity`) → check processor `pending` backlog. Never run two active ingesters
manually; the lease handles failover.

### RB-03 Testnet reset detected
Confirm with SDF announcements → start a new network epoch (admin command) → notify affected
orgs → archive previous-epoch data (never delete) → re-register destinations (orgs redeploy
vaults).

### RB-04 Reconciliation discrepancy
A run that is `incomplete` or `failed` found no discrepancy: it compared nothing. Its `status_reason`
says why: `indexer_behind` or `indexer_halted` (see IndexerLagHigh, RB-01), `balance_unreadable` (the
worker's log line "reconciliation failed" has the RPC error), `nothing_to_reconcile` (empty scope),
`internal_error` (the worker's log). Fix the cause and run it again.

For a discrepancy:

1. Open the exception: its details say which check failed (`chain_balance` is R1, `accounting_identity`
   is R2), the two amounts, the difference and the ledger. The deposits and outflows marked
   `discrepancy` are those no earlier run matched.
   A difference that never changes and equals what the vault held before it was registered is the known
   limitation in ledger-and-reconciliation §6.4.
2. R1 with chain > ledger: likely missed inbound. Search chain events for the destination since
   the last matched run; check `failed` / `ignored` chain events; check retention gaps.
3. R1 with chain < ledger: likely missed outflow, clawback, or a fake credit. Check
   `unsupported_asset` exceptions and outflow indexing.
4. R2 failure: **severity critical**. Ledger integrity issue. Freeze manual ledger actions; escalate.
5. Fix the root cause (decoder fix → replay). Re-run reconciliation. Document in the exception.

### RB-05 Webhook endpoint failing
Inspect delivery attempts (status codes, errors). If `ssrf_blocked`, the customer configured a
private URL. If 4xx, it is likely a signature verification bug on the customer side: point them
to the docs and test-event tool. Retry after the fix.

### RB-06 Leaked API key
Revoke immediately → search the API's logs for `"actor":{"type":"api_key","id":"<UUID of the key>"}` for usage since creation → identify affected
resources → notify the org owner with findings → recommend rotation of related secrets.

### RB-07 Database restore
**One server (§7 of environments-and-deployment.md):** `scripts/selfhost.sh restore FILE`, which stops the
services, saves the current state first and starts them again. Then run a reconciliation for each vault.

**A managed database:** Follow provider PITR procedure to a new instance → verify migrations version → point services
(read-only first) → run reconciliation for all destinations → re-ingest from chain where within
retention → switch traffic → post-incident review.

### RB-08 Suspected fake-token or dust attack
Exceptions spike for one destination → confirm the emitting contract is not allow-listed →
confirm no credits were created → check that a collective exception took over (automatic after 20
open ones per destination and type; `details.count` shows the size, `GET /v1/deposits?exception=` the
deposits) → inform the org, which closes it once the flood is over.

### RB-09 Webhook fan-out stuck or failing
Events are queued but no deliveries are created (`WebhookFanOutStuck`, `WebhookFanOutFailures`).
Check that at least one worker is running and can reach the database (`/healthz`, worker logs
`fan-out failed; retrying` with the error). Nothing is lost while it is down: every event stays in
`webhook_fanout_queue` until a worker fans it out, and a repeat never duplicates a delivery. Once a
worker is back, the backlog drains in batches of 100; watch `centrava_webhook_fanout_backlog_events`
fall to 0.

### RB-10 Webhook deliveries failing
`WebhookDispatchFailures`: the worker cannot reach the database to claim or record deliveries. Check
the worker logs (`claiming due deliveries failed`, `could not record a webhook attempt`). Nothing is
lost: an unrecorded attempt's lease expires after 60 s and the delivery is sent again (receivers
deduplicate on `webhook-id`).

`WebhookFailureRate`: many receivers are failing at once, which points at our side. Look at
`webhook_attempts.error_code` for recent attempts: `secret_unavailable` means the worker's
`WEBHOOK_SECRET_KEK` differs from the API's (fix the configuration; deliveries retry on their
schedule); `ssrf_blocked` or `dns` across many hosts means DNS trouble near the worker;
`timeout` or `connection` everywhere means outbound network trouble. A single organization's
failures are theirs to fix: they see `webhook_dead_letter` and `webhook_endpoint_disabled`
exceptions.

### RB-11 Housekeeping jobs failing
`HousekeepingFailing`: a scheduled clean-up (P6-T07; jobs listed in data-model §4.11) keeps failing.
Worker logs say `housekeeping job failed; it will be retried` with the job and error. Nothing breaks
at once: an expired idempotency key is reused by the API anyway, an old excerpt or an ended secret
overlap is only kept longer, and the auto-disable sweep only stops pausing broken endpoints. Fix the
cause (usually database reachability or permissions); the next scheduled run catches up, since each
job does whatever is due. pg-boss's own state is in the `pgboss` schema (`pgboss.job`,
`pgboss.schedule`).

### RB-12 A service is down
`ServiceDown` names it. `scripts/selfhost.sh status` shows its state, `scripts/selfhost.sh compose logs --tail 50
<service>` why. A service that refuses its settings says which one is wrong and starts again and again. All of
them down at once: the server or Docker. Nothing is lost: events wait on the network and webhooks in the
database. `server` means that the backup container or Caddy does not write or show its file (RB-15).

### RB-13 API errors or slowness
Find the requests in the API's log (`"statusCode":5`), each with its error and request ID. Many at once
usually have one cause: the database (`/readyz`, `DBConnectionsSaturated`), or the last update (go back to
the version before it). The dashboard "API and database" shows which route is slow. All connections in use:
look for a query that runs long (`pg_stat_activity`) before raising the pool's size.

### RB-14 An event could not be booked
The critical exception (`posting_failed` or `decode_failed`) in the platform organization names the event,
and the affected business has its own. The error is in the exception and in the indexer's log. It was tried
5 times, so waiting does not help: fix the cause, then replay the ledger (`pnpm db:replay`), which books it
once. `replay_divergence`: nothing was changed; compare the two versions in the exception with the network.

### RB-15 Backup missing or disk full
`scripts/selfhost.sh compose logs backup` says why. Often it is the disk: look with `df -h`, remove unused Docker
images (`docker image prune`), then old copies you have stored elsewhere. Never delete files inside PostgreSQL's
volume. Make a backup at once (`scripts/selfhost.sh backup`) and copy it away.

## 5. Incident process (lightweight)

Severity: **SEV1** (wrong balances / data leak / ingestion stopped > 30 min), **SEV2**
(degraded: lag, webhook failures), **SEV3** (minor). One incident lead; a timeline in the
incident issue; status page update for SEV1/2 (Beta); blameless post-incident review within
5 business days for SEV1/2, with action items tracked.
