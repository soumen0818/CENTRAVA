// Makes Grafana's dashboards (infra/monitoring/grafana/dashboards/*.json). Grafana's own format needs a
// hundred lines for a chart; here a chart is one line, so a review can see what it shows.
// Usage: pnpm monitoring:dashboards [--check]
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const folder = join(import.meta.dirname, "../infra/monitoring/grafana/dashboards");

/** Okabe-Ito: can be told apart with every kind of colour vision. Red is kept for what is wrong. */
const COLORS = ["#56B4E9", "#E69F00", "#009E73", "#CC79A7", "#F0E442", "#0072B2"];
const BAD = "#E5484D";
const GOOD = "#30A46C";
const WARN = "#F5A524";

type Series = readonly [legend: string, expr: string, look?: "bad"];
interface Panel {
  readonly title: string;
  readonly help: string;
  readonly width: number;
  readonly height: number;
  readonly json: Record<string, unknown>;
}

const datasource = { type: "prometheus", uid: "prometheus" };
const target = (expr: string, legendFormat: string, index: number, extra: object = {}) => ({
  datasource,
  expr,
  legendFormat,
  refId: String.fromCharCode(65 + index),
  ...extra,
});

interface ChartOptions {
  readonly unit?: string;
  readonly width?: number;
  /** A line at a value an alert or a target uses. */
  readonly limit?: number;
  readonly stack?: boolean;
}

function chart(title: string, help: string, series: readonly Series[], options: ChartOptions = {}): Panel {
  return {
    title,
    help,
    width: options.width ?? 12,
    height: 8,
    json: {
      type: "timeseries",
      targets: series.map(([legend, expr], i) => target(expr, legend, i)),
      fieldConfig: {
        defaults: {
          unit: options.unit ?? "short",
          min: 0,
          color: { mode: "palette-classic" },
          custom: {
            lineWidth: 2,
            fillOpacity: options.stack === true ? 40 : 0,
            showPoints: "never",
            spanNulls: false,
            stacking: { mode: options.stack === true ? "normal" : "none", group: "A" },
            thresholdsStyle: { mode: options.limit === undefined ? "off" : "dashed" },
          },
          thresholds: {
            mode: "absolute",
            steps: [
              { color: "transparent", value: null },
              ...(options.limit === undefined ? [] : [{ color: BAD, value: options.limit }]),
            ],
          },
        },
        // The colour belongs to the series, not to its place in the list.
        overrides: series.map(([, , look], i) => ({
          matcher: { id: "byFrameRefID", options: String.fromCharCode(65 + i) },
          properties: [
            !hasLabels(series[i]?.[0])
              ? { id: "color", value: { mode: "fixed", fixedColor: look === "bad" ? BAD : COLORS[i % COLORS.length] } }
              : { id: "color", value: { mode: "palette-classic-by-name" } },
          ],
        })),
      },
      options: {
        legend: { displayMode: "list", placement: "bottom", showLegend: true },
        tooltip: { mode: "multi", sort: "desc" },
      },
    },
  };
}

const hasLabels = (legend: string | undefined): boolean => legend?.includes("{{") ?? false;

interface NumberOptions {
  readonly unit?: string;
  readonly decimals?: number;
  /** [value, colour] in rising order; below the first one the colour is `base`. */
  readonly steps?: readonly (readonly [number, string])[];
  readonly base?: string;
  readonly texts?: Readonly<Record<string, readonly [text: string, color: string]>>;
  readonly width?: number;
}

const NO_DATA = { text: "no data", color: "#8E8E93", index: 0 };

/**
 * One number, big. Coloured only when it is good or bad. "No data" is neither: a service that is down
 * must not look healthy, so an empty answer becomes -1, which is shown in grey.
 */
function number(title: string, help: string, expr: string, options: NumberOptions = {}): Panel {
  return {
    title,
    help,
    width: options.width ?? 4,
    height: 4,
    json: {
      type: "stat",
      targets: [target(`max(${expr}) or vector(-1)`, "", 0, { instant: true })],
      fieldConfig: {
        defaults: {
          unit: options.unit ?? "short",
          ...(options.decimals === undefined ? {} : { decimals: options.decimals }),
          color: { mode: "thresholds" },
          thresholds: {
            mode: "absolute",
            steps: [
              { color: options.base ?? "text", value: null },
              ...(options.steps ?? []).map(([value, color]) => ({ color, value })),
            ],
          },
          mappings: [
            {
              type: "value",
              options: {
                "-1": NO_DATA,
                ...Object.fromEntries(
                  Object.entries(options.texts ?? {}).map(([value, [text, color]], index) => [
                    value,
                    { text, color, index: index + 1 },
                  ]),
                ),
              },
            },
            // 0 divided by 0: nothing happened in that time.
            { type: "special", options: { match: "nan", result: NO_DATA } },
          ],
        },
        overrides: [],
      },
      options: {
        colorMode: "value",
        graphMode: "none",
        justifyMode: "auto",
        textMode: "value",
        reduceOptions: { calcs: ["lastNotNull"], fields: "", values: false },
      },
    },
  };
}

function alertTable(): Panel {
  return {
    title: "Alerts now",
    help: "Empty is good. What to do is in the runbooks (docs/operations/observability-and-runbooks.md).",
    width: 24,
    height: 6,
    json: {
      type: "table",
      targets: [
        target('max by (alertname, alertstate, severity, job) (ALERTS{alertname!="Watchdog"})', "", 0, {
          instant: true,
          format: "table",
        }),
      ],
      fieldConfig: {
        defaults: { noValue: "Nothing is wrong", custom: { align: "left" } },
        overrides: [
          { matcher: { id: "byName", options: "Part" }, properties: [{ id: "noValue", value: "" }] },
          {
            matcher: { id: "byName", options: "State" },
            properties: [
              {
                id: "mappings",
                value: [
                  {
                    type: "value",
                    options: {
                      firing: { text: "firing", color: BAD, index: 0 },
                      pending: { text: "about to fire", color: WARN, index: 1 },
                    },
                  },
                ],
              },
              { id: "custom.cellOptions", value: { type: "color-text" } },
            ],
          },
        ],
      },
      options: { showHeader: true, cellHeight: "sm" },
      transformations: [
        {
          id: "organize",
          options: {
            excludeByName: { Time: true, Value: true },
            renameByName: { alertname: "Alert", alertstate: "State", severity: "Urgency", job: "Part" },
            indexByName: { alertname: 0, alertstate: 1, severity: 2, job: 3 },
          },
        },
      ],
    },
  };
}

interface Dashboard {
  readonly file: string;
  readonly title: string;
  readonly panels: readonly Panel[];
}

const p = (quantile: number, metric: string, by = "le", filter = "") =>
  `histogram_quantile(${quantile}, sum by (${by}) (rate(${metric}_bucket${filter}[$__rate_interval])))`;
const NOT_WAITING = 'route!~"/healthz|/readyz|/v1/deposit-addresses/:id/test-deposit"';
const NO_PROBES = 'route!~"/healthz|/readyz"';
const UP = { 0: ["DOWN", BAD], 1: ["up", GOOD] } as const;

const DASHBOARDS: readonly Dashboard[] = [
  {
    file: "overview",
    title: "Overview",
    panels: [
      alertTable(),
      number("API", "Does it answer?", 'up{job="api"}', { texts: UP, width: 3 }),
      number("Indexer", "Does it answer?", 'up{job="indexer"}', { texts: UP, width: 3 }),
      number("Worker", "Does it answer?", 'up{job="worker"}', { texts: UP, width: 3 }),
      number("Stellar RPC", "Can the indexer reach it?", 'min(centrava_indexer_dependency_up{dependency="rpc"})', {
        texts: UP,
        width: 3,
      }),
      number("Behind the network", "Ledgers; one is about 5 seconds.", "max(centrava_indexer_lag_ledgers)", {
        base: GOOD,
        steps: [
          [12, WARN],
          [60, BAD],
        ],
        width: 4,
      }),
      number(
        "Last backup",
        "One a day is made. An alert comes after 26 hours.",
        "time() - centrava_backup_last_success_timestamp_seconds",
        { unit: "s", decimals: 0, base: GOOD, steps: [[26 * 3600, BAD]], width: 4 },
      ),
      number(
        "Free disk",
        "PostgreSQL stops when the disk is full.",
        "centrava_disk_free_bytes / centrava_disk_size_bytes",
        {
          unit: "percentunit",
          decimals: 0,
          base: BAD,
          steps: [
            [0.1, WARN],
            [0.2, GOOD],
          ],
          width: 4,
        },
      ),
      chart("Deposits recorded per minute", "Unmatched ones could not be given to a customer.", [
        ["credited", 'sum(rate(centrava_deposits_total{attribution="attributed"}[$__rate_interval])) * 60'],
        ["unmatched", 'sum(rate(centrava_deposits_total{attribution="unmatched"}[$__rate_interval])) * 60'],
      ]),
      chart(
        "From ledger close to credited deposit",
        "95 of 100 deposits are at least this fast. The target is 30 s (dashed); usual is about 3 s. A new vault's first payments wait until its history is read.",
        [
          ["95 of 100", p(0.95, "centrava_deposit_credit_delay_seconds")],
          ["half", p(0.5, "centrava_deposit_credit_delay_seconds")],
        ],
        { unit: "s", limit: 30 },
      ),
      chart("API requests per second", "Without health checks.", [
        [
          "answered",
          `sum(rate(centrava_http_request_duration_seconds_count{status!~"5..", ${NO_PROBES}}[$__rate_interval]))`,
        ],
        [
          "server errors",
          `sum(rate(centrava_http_request_duration_seconds_count{status=~"5..", ${NO_PROBES}}[$__rate_interval])) or vector(0)`,
          "bad",
        ],
      ]),
      chart("Webhook deliveries per minute", "Attempts that did not succeed are tried again.", [
        ["succeeded", 'sum(rate(centrava_webhook_delivery_attempts_total{result="succeeded"}[$__rate_interval])) * 60'],
        [
          "not succeeded",
          'sum(rate(centrava_webhook_delivery_attempts_total{result!="succeeded"}[$__rate_interval])) * 60',
          "bad",
        ],
      ]),
    ],
  },
  {
    file: "indexer",
    title: "Indexer and processor",
    panels: [
      number("Behind the network", "Ledgers; one is about 5 seconds.", "max(centrava_indexer_lag_ledgers)", {
        base: GOOD,
        steps: [
          [12, WARN],
          [60, BAD],
        ],
      }),
      number("Waiting to be booked", "Events stored but not processed.", "max(centrava_processor_pending_events)", {
        steps: [
          [100, WARN],
          [1000, BAD],
        ],
        base: GOOD,
      }),
      number(
        "Time until the RPC forgets",
        "How long the indexer could be off without missing a ledger.",
        "min(centrava_indexer_retention_headroom_ledgers) * 5",
        { unit: "s", decimals: 1, base: BAD, steps: [[86_400, GOOD]] },
      ),
      number(
        "Stopped streams",
        "A stream stops on purpose rather than skip a payment.",
        'sum(centrava_stream_status{status=~"halted_.*"})',
        { base: GOOD, steps: [[1, BAD]] },
      ),
      number(
        "Booking deposits",
        "Indexers that hold the processor's lease; exactly one should.",
        'sum(centrava_indexer_leases_held{lease="processor"})',
        {
          base: BAD,
          steps: [
            [1, GOOD],
            [2, BAD],
          ],
        },
      ),
      number(
        "Set aside",
        "Events of the last day that could not be booked.",
        'sum(increase(centrava_processor_events_total{result="failed"}[1d]))',
        {
          decimals: 0,
          base: GOOD,
          steps: [[0.5, BAD]],
        },
      ),
      chart(
        "Ledgers behind the network",
        "An alert comes above 60 (dashed).",
        [["stream {{stream}}", "max by (stream) (centrava_indexer_lag_ledgers)"]],
        {
          limit: 60,
        },
      ),
      chart("Events per second, by result", "Ignored: transfers that concern no vault of ours.", [
        ["processed", 'sum(rate(centrava_processor_events_total{result="processed"}[$__rate_interval]))'],
        ["ignored", 'sum(rate(centrava_processor_events_total{result="ignored"}[$__rate_interval]))'],
        ["tried again", 'sum(rate(centrava_processor_events_total{result="retry"}[$__rate_interval]))'],
        ["set aside", 'sum(rate(centrava_processor_events_total{result="failed"}[$__rate_interval]))', "bad"],
      ]),
      chart(
        "Answer time of the Stellar RPC",
        "95 of 100 calls, with their retries.",
        [["{{method}}", p(0.95, "centrava_rpc_request_duration_seconds", "le, method")]],
        {
          unit: "s",
          limit: 5,
        },
      ),
      chart("Calls to the Stellar RPC per second", "", [
        ["ok", 'sum(rate(centrava_rpc_request_duration_seconds_count{outcome="ok"}[$__rate_interval]))'],
        [
          "failed",
          'sum(rate(centrava_rpc_request_duration_seconds_count{outcome="error"}[$__rate_interval])) or vector(0)',
          "bad",
        ],
      ]),
    ],
  },
  {
    file: "webhooks",
    title: "Webhooks and reconciliation",
    panels: [
      number(
        "Oldest event waiting",
        "To be turned into deliveries. Alert above 60 s.",
        "max(centrava_webhook_fanout_oldest_age_seconds)",
        {
          unit: "s",
          decimals: 0,
          base: GOOD,
          steps: [
            [10, WARN],
            [60, BAD],
          ],
          width: 6,
        },
      ),
      number("Being sent now", "", "sum(centrava_webhook_deliveries_in_flight)", { width: 6 }),
      number(
        "Succeeded, last hour",
        "Of all attempts.",
        'sum(increase(centrava_webhook_delivery_attempts_total{result="succeeded"}[1h])) / sum(increase(centrava_webhook_delivery_attempts_total[1h]))',
        {
          unit: "percentunit",
          decimals: 0,
          base: BAD,
          steps: [
            [0.5, WARN],
            [0.95, GOOD],
          ],
          width: 6,
        },
      ),
      number(
        "Differences found, last day",
        "Runs in which the network and the ledger did not agree.",
        'sum(increase(centrava_reconciliation_runs_total{result="discrepancy"}[1d]))',
        {
          decimals: 0,
          base: GOOD,
          steps: [[0.5, BAD]],
          width: 6,
        },
      ),
      chart(
        "Attempts per minute, by result",
        "Retrying: tried again later. Dead: given up after the last try.",
        [["{{result}}", "sum by (result) (rate(centrava_webhook_delivery_attempts_total[$__rate_interval])) * 60"]],
        {
          stack: true,
        },
      ),
      chart(
        "Answer time of the receivers",
        "The limit is 10 s.",
        [
          ["95 of 100", p(0.95, "centrava_webhook_delivery_attempt_duration_seconds")],
          ["half", p(0.5, "centrava_webhook_delivery_attempt_duration_seconds")],
        ],
        { unit: "s" },
      ),
      chart("Events waiting", "", [["events", "max(centrava_webhook_fanout_backlog_events)"]]),
      chart(
        "Reconciliations per hour, by result",
        "Incomplete and failed runs compared nothing.",
        [["{{result}}", "sum by (result) (increase(centrava_reconciliation_runs_total[1h]))"]],
        {
          stack: true,
        },
      ),
    ],
  },
  {
    file: "api",
    title: "API and database",
    panels: [
      number(
        "Server errors",
        "Of all answers in the last 5 minutes. Alert above 2 %.",
        `(sum(rate(centrava_http_request_duration_seconds_count{status=~"5..", ${NO_PROBES}}[5m])) or vector(0)) / sum(rate(centrava_http_request_duration_seconds_count{${NO_PROBES}}[5m]))`,
        {
          unit: "percentunit",
          decimals: 1,
          base: GOOD,
          steps: [[0.02, BAD]],
          width: 8,
        },
      ),
      number(
        "95 of 100 requests within",
        "Last 5 minutes.",
        `histogram_quantile(0.95, sum by (le) (rate(centrava_http_request_duration_seconds_bucket{${NO_PROBES}}[5m])))`,
        {
          unit: "s",
          base: GOOD,
          steps: [
            [1, WARN],
            [2, BAD],
          ],
          width: 8,
        },
      ),
      number(
        "Waiting for the database",
        "Callers without a free connection.",
        "sum(centrava_db_pool_waiting_requests)",
        {
          base: GOOD,
          steps: [[1, WARN]],
          width: 8,
        },
      ),
      chart("Requests per second, by status", "4xx: the caller's mistake. 5xx: ours.", [
        [
          "2xx and 3xx",
          `sum(rate(centrava_http_request_duration_seconds_count{status=~"[23]..", ${NO_PROBES}}[$__rate_interval]))`,
        ],
        [
          "4xx",
          `sum(rate(centrava_http_request_duration_seconds_count{status=~"4..", ${NO_PROBES}}[$__rate_interval]))`,
        ],
        [
          "5xx",
          `sum(rate(centrava_http_request_duration_seconds_count{status=~"5..", ${NO_PROBES}}[$__rate_interval])) or vector(0)`,
          "bad",
        ],
      ]),
      chart(
        "Answer time",
        "",
        [
          ["95 of 100", p(0.95, "centrava_http_request_duration_seconds", "le", `{${NO_PROBES}}`)],
          ["half", p(0.5, "centrava_http_request_duration_seconds", "le", `{${NO_PROBES}}`)],
        ],
        { unit: "s" },
      ),
      chart(
        "The five slowest routes",
        "95 of 100 requests within. Without test deposits, which wait for the network.",
        [
          [
            "{{method}} {{route}}",
            `topk(5, ${p(0.95, "centrava_http_request_duration_seconds", "le, method, route", `{${NOT_WAITING}}`)})`,
          ],
        ],
        {
          unit: "s",
        },
      ),
      chart("Database connections in use", "By service and pool. Alert above 85 % of a pool.", [
        ["{{service}} {{pool}}", "sum by (service, pool) (centrava_db_pool_busy_connections)"],
      ]),
      chart(
        "Memory of the services",
        "",
        [["{{service}}", "sum by (service) (centrava_process_resident_memory_bytes)"]],
        { unit: "bytes" },
      ),
      chart("Processor time", "1 is one whole processor.", [
        ["{{service}}", "sum by (service) (rate(centrava_process_cpu_seconds_total[$__rate_interval]))"],
      ]),
    ],
  },
];

/** Left to right, a new row when the next panel does not fit. */
function layout(panels: readonly Panel[]): Record<string, unknown>[] {
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  return panels.map((panel, index) => {
    if (x + panel.width > 24) {
      x = 0;
      y += rowHeight;
      rowHeight = 0;
    }
    const gridPos = { x, y, w: panel.width, h: panel.height };
    x += panel.width;
    rowHeight = Math.max(rowHeight, panel.height);
    return { id: index + 1, title: panel.title, description: panel.help, datasource, gridPos, ...panel.json };
  });
}

const check = process.argv.includes("--check");
let outdated = 0;
for (const { file, title, panels } of DASHBOARDS) {
  const json = `${JSON.stringify(
    {
      uid: `centrava-${file}`,
      title,
      tags: ["centrava"],
      schemaVersion: 41,
      editable: false,
      refresh: "30s",
      time: { from: "now-6h", to: "now" },
      timezone: "utc",
      links: [{ type: "dashboards", tags: ["centrava"], title: "Centrava", asDropdown: false, includeVars: false }],
      panels: layout(panels),
    },
    null,
    2,
  )}\n`;
  const path = join(folder, `${file}.json`);
  if (check) {
    let current = "";
    try {
      current = readFileSync(path, "utf8");
    } catch {
      // Missing: outdated.
    }
    if (current !== json) {
      outdated++;
      console.error(`${file}.json is outdated: run \`pnpm monitoring:dashboards\``);
    }
  } else {
    writeFileSync(path, json);
  }
}
if (outdated > 0) process.exit(1);
console.log(check ? "Dashboards are up to date." : `Wrote ${DASHBOARDS.length} dashboards.`);
