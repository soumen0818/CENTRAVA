# @centrava/observability

Logger factory with redaction, request IDs, metrics registry, optional OpenTelemetry.

| | |
|---|---|
| **Status** | Implemented in **P1-T05** ([plan](../../docs/plan/implementation-plan.md)). |
| **May import** | core ([module boundaries](../../docs/engineering/repository-structure.md#2-module-boundaries-enforced-by-dependency-cruiser-in-ci)) |
| **Visibility** | internal (`private: true`) |

## What it provides

| Export | Purpose |
|---|---|
| `createLogger`, `loggerOptions` | Pino JSON logger: ISO time, `service` field, text levels, and **redaction** of secrets (`REDACT_PATHS`: passwords, tokens, API keys, `authorization`/`cookie` headers, …) |
| `httpLoggerOptions` | pino-http options (used through `nestjs-pino`): one "request completed" line per request, `requestId` on every line, 4xx → `warn`, 5xx → `error`, probe and `/metrics` paths not logged |
| `genRequestId`, `newRequestId`, `clientRequestId` | Creates a `req_…` TypeID per request and returns it in `Centrava-Request-Id`; a well-formed client `X-Request-Id` (8–128 chars of `A-Z a-z 0-9 . _ : -`) is echoed back and logged as `clientRequestId`, never used as our ID |
| `createMetricsRegistry`, `startMetricsServer` | Prometheus registry with default process metrics, `centrava_` prefix and a `service` label; a tiny server that serves only `GET /metrics` |
| `startTracing` | OpenTelemetry traces over OTLP/HTTP when `OTEL_EXPORTER_OTLP_ENDPOINT` is set; does nothing (and loads nothing) when it is not |

How each app uses it:

| App | Logs | Metrics | Traces |
|---|---|---|---|
| api | JSON to stdout | separate internal port `API_METRICS_PORT` (default 9464); **never** on the public port 4000 | optional |
| indexer, worker | JSON to stdout | `GET /metrics` on the app port (internal services) | optional |

Rule: metric labels stay low-cardinality (no organisation IDs, addresses or amounts on
high-volume metrics). See [observability and runbooks](../../docs/operations/observability-and-runbooks.md).

## Scripts

| Command | What it does |
|---|---|
| `pnpm build` | compiles `src/` to `dist/` (ESM + type declarations) |
| `pnpm typecheck` | type-checks sources and tests |
| `pnpm test` | runs unit tests with Vitest |
