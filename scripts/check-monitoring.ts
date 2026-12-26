// Keeps the monitoring honest (plan P10-T05): an alert on a metric that nobody measures looks fine and never
// fires. Usage: pnpm monitoring:check   (Docker runs promtool: are the rules valid, and do their tests pass?)
//
//   1. every metric in the rules and dashboards exists in the code;
//   2. the alert table in the documentation and the rules name the same alerts, with the same urgency;
//   3. every alert leads to a runbook section that exists;
//   4. the dashboards are up to date.
import { execFileSync } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const problems: string[] = [];

// 1. Metrics: `name("x")`, `gauge("x", …)` and `${METRIC_PREFIX}x` in the code; whole names in the backup script.
const sources = globSync(["apps/*/src/**/*.ts", "packages/observability/src/*.ts"], { cwd: root }).filter(
  (path) => !path.endsWith(".test.ts"),
);
const measured = new Set<string>();
for (const path of sources) {
  const text = read(path);
  for (const [, name] of text.matchAll(/(?:\bname\(|\bgauge\(\s*|\$\{METRIC_PREFIX\})["`]?([a-z][a-z_]+)["`]/g)) {
    measured.add(`centrava_${name}`);
  }
}
for (const [, name] of read("infra/compose/selfhost/backup.sh").matchAll(/# TYPE (centrava_[a-z_]+)/g)) {
  measured.add(name as string);
}
const rules = read("infra/monitoring/alerts.yml");
const used = new Map<string, string>();
for (const path of [
  "infra/monitoring/alerts.yml",
  ...globSync("infra/monitoring/grafana/dashboards/*.json", { cwd: root }),
]) {
  for (const [name] of read(path).matchAll(/centrava_[a-z_]+/g)) used.set(name, path);
}
for (const [name, path] of used) {
  // prom-client's own metrics about the process.
  if (/^centrava_(process|nodejs)_/.test(name)) continue;
  if (!measured.has(name) && !measured.has(name.replace(/_(bucket|count|sum)$/, ""))) {
    problems.push(`${path} uses ${name}, which nothing measures`);
  }
}
if (used.size < 30) problems.push("found suspiciously few metrics: did a file move?");

// 2. The table in the documentation: | Name | condition | severity |
const documentation = read("docs/operations/observability-and-runbooks.md");
const listed = new Map(
  [...documentation.matchAll(/^\| ([A-Z]\w+) \| .+ \| \**(page|ticket|heartbeat)\b.*\|$/gm)].map((m) => [m[1], m[2]]),
);
const alerts = [...rules.matchAll(/- alert: (\w+)\n([\s\S]*?)(?=\n {6}- alert: |\n {2}- name: |$)/g)].map(
  ([, name = "", body = ""]) => ({
    name,
    severity: /severity: (\w+)/.exec(body)?.[1],
    runbook: /runbook: \S+#(\S+)/.exec(body)?.[1],
  }),
);
for (const { name, severity } of alerts) {
  if (listed.get(name) !== severity) {
    problems.push(
      `${name} is "${severity}" in alerts.yml, but "${listed.get(name) ?? "missing"}" in the documentation`,
    );
  }
}
for (const name of listed.keys()) {
  if (!alerts.some((alert) => alert.name === name)) problems.push(`${name} is documented, but not in alerts.yml`);
}

// 3. GitHub's anchors: lower case, punctuation removed, spaces to dashes.
const anchors = new Set(
  [...documentation.matchAll(/^#+ (.+)$/gm)].map(([, heading = ""]) =>
    heading
      .toLowerCase()
      .replace(/[^\w\s-]/g, "")
      .trim()
      .replace(/ /g, "-"),
  ),
);
const tests = read("infra/monitoring/alerts.test.yml");
for (const { name, runbook } of alerts) {
  if (name !== "Watchdog" && (runbook === undefined || !anchors.has(runbook))) {
    problems.push(`${name}: its runbook section "#${runbook}" does not exist`);
  }
  if (!tests.includes(`alertname="${name}"`)) problems.push(`${name} has no test in alerts.test.yml`);
}

for (const problem of problems) console.error(`monitoring: ${problem}`);
if (problems.length > 0) process.exit(1);

// 4. and the rules themselves.
execFileSync("node", [join(import.meta.dirname, "monitoring-dashboards.ts"), "--check"], { stdio: "inherit" });
const image = /image: (prom\/prometheus:\S+)/.exec(read("infra/compose/docker-compose.selfhost.yml"))?.[1];
if (image === undefined) throw new Error("no Prometheus image in docker-compose.selfhost.yml");
const promtool = (...args: string[]) =>
  execFileSync(
    "docker",
    [
      "run",
      "--rm",
      "--entrypoint",
      "promtool",
      "--volume",
      `${join(root, "infra/monitoring")}:/rules:ro`,
      image,
      ...args,
    ],
    { stdio: ["ignore", "inherit", "inherit"] },
  );
promtool("check", "rules", "/rules/alerts.yml");
promtool("test", "rules", "/rules/alerts.test.yml");
console.log(`Monitoring is consistent: ${alerts.length} alerts, ${used.size} metrics.`);
