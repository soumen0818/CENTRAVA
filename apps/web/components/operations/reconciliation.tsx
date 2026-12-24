"use client";

import {
  createReconciliationRun,
  getReconciliationRun,
  listReconciliationRuns,
  type ReconciliationItem,
  type ReconciliationRun,
  type ReconciliationRunWithResults,
} from "@centrava/sdk/api";
import { STATUS_VOCABULARY } from "@centrava/ui";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  AmountDisplay,
  Button,
  type DataColumn,
  DataTable,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  PermissionGate,
  StatusBadge,
  TimeDisplay,
} from "@centrava/ui/react";
import { useMutation } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { unwrap } from "../../lib/api-problem";
import { dayRange, filterSearch, readCursor, readFilters } from "../../lib/list-filters";
import { flagText, STATUS_REASONS } from "../../lib/reconciliation-texts";
import { ProblemAlert } from "../setup/problem-alert";
import { useShell } from "../shell/shell-context";
import { Actor } from "./actor";
import { FilterBar } from "./filter-bar";
import { CopyJson, DestinationLink, RecordLink, Section, usePath } from "./movement-parts";
import { Facts, ListView, PageHeader, RecordView, StaleData } from "./page-parts";
import { LIVE_POLL_MS, useApiQuery, useAssets, useDestinations, useRefresh } from "./queries";

/** How often a page asks about a run in progress. */
const RUNNING_POLL_MS = 2_000;
const RADIO = "mt-0.5 size-4 shrink-0 accent-[var(--accent)]";

const balances = (n: number) => (n === 1 ? "1 balance" : `${n.toLocaleString("en")} balances`);

function useSymbols() {
  const symbols = new Map(useAssets().map((asset) => [asset.id, asset.symbol]));
  return (id: string) => symbols.get(id) ?? id;
}

function Choice({
  name,
  legend,
  all,
  options,
}: {
  name: string;
  legend: string;
  all: string;
  options: readonly (readonly [id: string, label: string])[];
}) {
  const [some, setSome] = useState(false);
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1.5 text-label font-medium">{legend}</legend>
      {[
        [false, all],
        [true, "Only these"],
      ].map(([value, label]) => (
        <label key={String(value)} className="flex items-start gap-2">
          <input
            type="radio"
            name={`${name}_scope`}
            value={value ? "some" : "all"}
            checked={some === value}
            onChange={() => setSome(value === true)}
            className={RADIO}
          />
          {label}
        </label>
      ))}
      {some ? (
        <div className="flex max-h-48 flex-col gap-2 overflow-y-auto pl-6">
          {options.map(([id, label]) => (
            <label key={id} className="flex items-start gap-2">
              <input type="checkbox" name={name} value={id} className={RADIO} />
              <span className="min-w-0 break-words">{label}</span>
            </label>
          ))}
        </div>
      ) : null}
    </fieldset>
  );
}

/** The button and its form. Starting one opens the run's page, which follows it. */
export function RunReconciliation({ variant = "primary" }: { variant?: "primary" | "secondary" }) {
  const { client, permissions } = useShell();
  const router = useRouter();
  const path = usePath();
  const refresh = useRefresh();
  const destinations = useDestinations().list;
  const [open, setOpen] = useState(false);
  const [invalid, setInvalid] = useState<string | null>(null);
  const start = useMutation({
    mutationFn: (body: { destinations?: string[]; assets?: string[] }) =>
      unwrap(createReconciliationRun({ client, body })),
    onSuccess: async (run) => {
      await refresh("reconciliation-runs");
      setOpen(false);
      router.push(path(`reconciliation/${run.id}`));
    },
  });
  // Only assets some destination accepts: comparing any other would compare nothing.
  const accepted = new Map(destinations.flatMap((d) => d.allowed_assets.map((asset) => [asset.id, asset.symbol])));
  const change = (next: boolean) => {
    if (start.isPending) return;
    start.reset();
    setInvalid(null);
    setOpen(next);
  };
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const body: { destinations?: string[]; assets?: string[] } = {};
    for (const name of ["destinations", "assets"] as const) {
      if (form.get(`${name}_scope`) !== "some") continue;
      const chosen = form.getAll(name).map(String);
      if (chosen.length === 0) return setInvalid(`Choose at least one of the ${name}, or compare all of them.`);
      body[name] = chosen;
    }
    setInvalid(null);
    start.mutate(body);
  };
  return (
    <>
      <PermissionGate
        allowed={permissions.has("reconciliation:run")}
        reason="Your role cannot run a reconciliation. Ask an owner, admin or operator."
      >
        <Button variant={variant} onClick={() => change(true)}>
          Run reconciliation
        </Button>
      </PermissionGate>
      <Dialog open={open} onOpenChange={change}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Run a reconciliation</DialogTitle>
            <DialogDescription>
              Compares what your destinations hold on the network with Centrava's ledger. It only reads: neither the
              network nor the ledger changes.
            </DialogDescription>
          </DialogHeader>
          <form method="post" onSubmit={onSubmit} className="flex flex-col gap-4">
            <Choice
              name="destinations"
              legend="Destinations"
              all="All destinations"
              options={destinations.map((d) => [d.id, d.label] as const)}
            />
            <Choice name="assets" legend="Assets" all="All assets" options={[...accepted]} />
            {invalid ? (
              <p role="alert" className="text-label text-danger">
                {invalid}
              </p>
            ) : null}
            <ProblemAlert error={start.error} />
            <Button type="submit" className="self-end" disabled={start.isPending}>
              {start.isPending ? "Starting…" : "Start"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

function resultText({ status, summary }: ReconciliationRun): string {
  if (status === "running") return "Comparing…";
  if (status === "incomplete" || status === "failed") return "Nothing was compared";
  const parts = [`${balances(summary.items)} compared`];
  if (summary.discrepancies > 0) parts.push(`${summary.discrepancies} different`);
  if (summary.unbalanced_assets > 0) parts.push("the ledger does not add up");
  return parts.join(", ");
}

function scopeText({ scope }: ReconciliationRun): string {
  const part = (ids: string[] | null, one: string, many: string) =>
    ids === null ? `all ${many}` : ids.length === 1 ? `1 ${one}` : `${ids.length} ${many}`;
  const text = `${part(scope.destinations, "destination", "destinations")}, ${part(scope.assets, "asset", "assets")}`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function ReconciliationRunsPage() {
  const { client } = useShell();
  const path = usePath();
  const params = useSearchParams();
  const filters = readFilters(params, ["run_status", "from", "to"]);
  const cursor = readCursor(params, "rec");
  const { start, end } = dayRange(filters.values);
  const status = filters.values.run_status as ReconciliationRun["status"] | undefined;
  const query = useApiQuery(
    ["reconciliation-runs", "list", filters.values, cursor],
    () =>
      unwrap(
        listReconciliationRuns({
          client,
          query: {
            ...(status ? { status: [status] } : {}),
            ...(start ? { "started[gte]": start } : {}),
            ...(end ? { "started[lt]": end } : {}),
            ...(cursor ? { starting_after: cursor } : {}),
          },
        }),
      ),
    { keepPrevious: true, refetchInterval: cursor ? false : LIVE_POLL_MS },
  );
  const columns: [DataColumn<ReconciliationRun>, ...DataColumn<ReconciliationRun>[]] = [
    {
      id: "started",
      header: "Started",
      cell: (run) => (
        <>
          <RecordLink href={path(`reconciliation/${run.id}`)}>
            <span className="sr-only">Run, </span>
            <TimeDisplay at={run.started_at} className="whitespace-nowrap" />
          </RecordLink>
          <span className="block text-caption text-secondary md:hidden">{resultText(run)}</span>
        </>
      ),
    },
    { id: "status", header: "Result", cell: (run) => <StatusBadge kind="reconciliationRun" status={run.status} /> },
    { id: "summary", header: "Found", hideBelow: "md", cell: resultText },
    { id: "scope", header: "Compared", hideBelow: "lg", cell: scopeText },
    {
      id: "ledger",
      header: "At ledger",
      align: "end",
      hideBelow: "xl",
      cell: (run) => run.snapshot_ledger?.toLocaleString("en"),
    },
    { id: "who", header: "Started by", hideBelow: "lg", cell: (run) => <Actor actor={run.requested_by} /> },
  ];
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Reconciliation"
        description="Does the network hold exactly what the ledger says? Each run compares the two, to the last unit."
        actions={<RunReconciliation />}
      />
      <StaleData />
      <FilterBar
        filters={filters}
        fields={[
          {
            kind: "select",
            name: "run_status",
            label: "Result",
            options: Object.entries(STATUS_VOCABULARY.reconciliationRun).map(([value, { label }]) => [value, label]),
          },
          { kind: "date", name: "from", label: "From (UTC)" },
          { kind: "date", name: "to", label: "To (UTC)" },
        ]}
      />
      <ListView
        label="Reconciliation runs"
        query={query}
        columns={columns}
        empty={
          Object.keys(filters.values).length > 0
            ? { title: "No runs match", description: "Change or clear the filters to see more." }
            : {
                title: "No reconciliations yet",
                description: "Run one after your first deposit, and then whenever you want to be sure.",
              }
        }
      />
    </div>
  );
}

/** The newest run, for pages that show balances. Null: there is none. */
export function useLastRun() {
  const { client, permissions } = useShell();
  return useApiQuery(
    ["reconciliation-runs", "last"],
    async () => (await unwrap(listReconciliationRuns({ client, query: { limit: "1" } }))).data[0] ?? null,
    { enabled: permissions.has("reconciliation:read"), refetchInterval: LIVE_POLL_MS },
  );
}

const scopeCovers = (scope: ReconciliationRun["scope"], item: ReconciliationItem) =>
  (scope.destinations?.includes(item.destination) ?? true) && (scope.assets?.includes(item.asset.id) ?? true);

/** How many earlier runs a page reads to find the last match. */
const MAX_EARLIER_RUNS = 20;

/**
 * Links to the payments to look at first: those after the last run in which this balance matched. That
 * run may have found something else wrong, so its own result does not matter.
 */
function SinceLastMatch({ run, item }: { run: ReconciliationRun; item: ReconciliationItem }) {
  const { client } = useShell();
  const path = usePath();
  const query = useApiQuery(["last-match", run.id, item.destination, item.asset.id], async () => {
    const page = await unwrap(
      listReconciliationRuns({
        client,
        query: { status: ["matched", "discrepancy"], starting_after: run.id, limit: String(MAX_EARLIER_RUNS) },
      }),
    );
    for (const { id } of page.data.filter(({ scope }) => scopeCovers(scope, item))) {
      const { items } = await unwrap(getReconciliationRun({ client, path: { id } }));
      const same = items.find((i) => i.destination === item.destination && i.asset.id === item.asset.id);
      if (same?.status === "matched") return { ledger: same.ledger, complete: true };
    }
    return { ledger: null, complete: !page.has_more };
  });
  const matchedAt = query.data?.ledger ?? null;
  const search = filterSearch({
    destination: item.destination,
    asset: item.asset.id,
    ledger_from: matchedAt === null ? undefined : String(matchedAt + 1),
    ledger_to: String(item.ledger),
  });
  return (
    <>
      <RecordLink href={path(`deposits${search}`)}>Deposits</RecordLink> and{" "}
      <RecordLink href={path(`outflows${search}`)}>outflows</RecordLink>{" "}
      {query.isError
        ? "up to this ledger. The last match could not be looked up."
        : matchedAt === null
          ? `up to this ledger. This balance did not match in ${query.data?.complete ? "any earlier run" : `the ${MAX_EARLIER_RUNS} runs before this one`}.`
          : `since it last matched, at ledger ${matchedAt.toLocaleString("en")}.`}
    </>
  );
}

function Money({ of, asset }: { of: { amount: string }; asset: ReconciliationItem["asset"] }) {
  return <AmountDisplay raw={of.amount} decimals={asset.decimals} asset={asset.symbol} />;
}

function Flags({ flags }: { flags: readonly string[] }) {
  if (flags.length === 0) return null;
  return (
    <ul className="text-caption text-secondary">
      {flags.map((flag) => (
        <li key={flag}>Worth a look: {flagText(flag)}</li>
      ))}
    </ul>
  );
}

function Difference({ run, item }: { run: ReconciliationRun; item: ReconciliationItem }) {
  const path = usePath();
  const { permissions } = useShell();
  const { asset, difference } = item;
  const less = difference.amount.startsWith("-");
  return (
    <Section title={`${asset.symbol} does not match`}>
      <p>
        The network holds <Money of={{ amount: difference.amount.replace("-", "") }} asset={asset} />{" "}
        {less ? "less" : "more"} than the ledger records.
      </p>
      <Facts
        items={[
          ["Destination", <DestinationLink key="d" id={item.destination} />],
          ["On the network", <Money key="n" of={item.onchain_balance} asset={asset} />],
          ["In the ledger", <Money key="l" of={item.ledger_balance} asset={asset} />],
          ["Of that, in suspense", <Money key="s" of={item.suspense} asset={asset} />],
          ["Unexplained outflows", <Money key="u" of={item.unclassified_outflow} asset={asset} />],
          ["Compared at ledger", item.ledger.toLocaleString("en")],
          ["Look at", <SinceLastMatch key="m" run={run} item={item} />],
          ...(item.exception && permissions.has("exceptions:read")
            ? [
                [
                  "Exception",
                  <RecordLink key="e" href={path(`exceptions/${item.exception}`)}>
                    Work on this difference
                  </RecordLink>,
                ] as const,
              ]
            : []),
        ]}
      />
      <Flags flags={item.flags} />
    </Section>
  );
}

/** A discrepancy's flags are not repeated here: they are with its details, above the table. */
function ItemResult({ item }: { item: ReconciliationItem }) {
  return (
    <>
      <StatusBadge kind="reconciliationRun" status={item.status} />
      {item.status === "matched" ? <Flags flags={item.flags} /> : null}
    </>
  );
}

const ITEM_COLUMNS: [DataColumn<ReconciliationItem>, ...DataColumn<ReconciliationItem>[]] = [
  {
    id: "destination",
    header: "Destination",
    cell: (item) => (
      <>
        <DestinationLink id={item.destination} />
        <span className="block text-caption text-secondary">{item.asset.symbol}</span>
        <div className="mt-1 md:hidden">
          <ItemResult item={item} />
        </div>
      </>
    ),
  },
  {
    id: "network",
    header: "On the network",
    align: "end",
    hideBelow: "md",
    cell: (item) => <Money of={item.onchain_balance} asset={item.asset} />,
  },
  {
    id: "ledger",
    header: "In the ledger",
    align: "end",
    hideBelow: "md",
    cell: (item) => <Money of={item.ledger_balance} asset={item.asset} />,
  },
  {
    id: "difference",
    header: "Difference",
    align: "end",
    hideBelow: "xl",
    cell: (item) => <Money of={item.difference} asset={item.asset} />,
  },
  {
    id: "amounts",
    header: "Amounts",
    align: "end",
    phoneOnly: true,
    cell: (item) => (
      <>
        <span className="block text-caption text-secondary">On the network</span>
        <Money of={item.onchain_balance} asset={item.asset} />
        <span className="block text-caption text-secondary">In the ledger</span>
        <Money of={item.ledger_balance} asset={item.asset} />
      </>
    ),
  },
  {
    id: "status",
    header: "Result",
    hideBelow: "md",
    cell: (item) => <ItemResult item={item} />,
  },
];

function AssetCheck({ check }: { check: ReconciliationRunWithResults["asset_checks"][number] }) {
  const path = usePath();
  const { permissions } = useShell();
  const { asset } = check;
  const money = (of: { amount: string }) => <Money of={of} asset={asset} />;
  return (
    <div className="flex flex-col gap-3">
      <h3 className="text-label">{asset.symbol}</h3>
      <Facts
        items={[
          ["Held by destinations", money(check.holdings)],
          ["Owed to customers", money(check.customer_liability)],
          ["In suspense", money(check.suspense)],
          ["Unexplained outflows", money(check.unclassified_outflow)],
          ...(check.treasury_out.amount === "0" ? [] : [["Your own outflows", money(check.treasury_out)] as const]),
          ...(check.adjustments.amount === "0" ? [] : [["Adjustments", money(check.adjustments)] as const]),
        ]}
      />
      {check.balanced ? (
        <p className="text-secondary">These add up exactly.</p>
      ) : (
        <p role="alert" className="text-danger">
          These do not add up: {money(check.imbalance)} is unaccounted for. This should never happen: contact whoever
          runs this installation.{" "}
          {check.exception && permissions.has("exceptions:read") ? (
            <RecordLink href={path(`exceptions/${check.exception}`)}>Open the exception</RecordLink>
          ) : null}
        </p>
      )}
      <Flags flags={check.flags} />
    </div>
  );
}

function Outcome({ run }: { run: ReconciliationRunWithResults }) {
  const { status, summary } = run;
  switch (status) {
    case "running":
      return (
        <Alert tone="info">
          <AlertTitle>Comparing…</AlertTitle>
          <AlertDescription>
            Centrava reads each balance from the network, waits until it has recorded everything up to that ledger, and
            compares. This usually takes seconds, at most a few minutes. The result appears here by itself.
          </AlertDescription>
        </Alert>
      );
    case "matched":
      return (
        <Alert tone="success">
          <AlertTitle>Everything matches</AlertTitle>
          <AlertDescription className="text-primary">
            {balances(summary.items)} compared: the network holds exactly what the ledger says.
          </AlertDescription>
        </Alert>
      );
    case "discrepancy":
      return (
        <Alert tone="danger">
          <AlertTitle>
            {summary.discrepancies > 0
              ? `${summary.discrepancies} of ${balances(summary.items)} ${summary.discrepancies === 1 ? "does" : "do"} not match`
              : "The ledger does not add up"}
          </AlertTitle>
          <AlertDescription className="text-primary">
            Nothing was changed. Each problem has an exception, so that it stays open until someone has settled it.
          </AlertDescription>
        </Alert>
      );
    case "incomplete":
    case "failed":
      return (
        <Alert tone="warning">
          <AlertTitle>Nothing was compared</AlertTitle>
          <AlertDescription className="text-primary">
            {run.status_reason ? STATUS_REASONS[run.status_reason] : null} This says nothing about whether your balances
            match.
          </AlertDescription>
        </Alert>
      );
  }
}

function RunRecord({ run }: { run: ReconciliationRunWithResults }) {
  const symbolOf = useSymbols();
  const different = run.items.filter((item) => item.status === "discrepancy");
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Reconciliation run"
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge kind="reconciliationRun" status={run.status} />
            <span className="font-mono text-code break-all">{run.id}</span>
          </span>
        }
        actions={
          <>
            <CopyJson value={run} />
            <RunReconciliation variant="secondary" />
          </>
        }
      />
      <StaleData />
      {/* One live region for the run's whole life, so a screen reader hears the result. */}
      <div aria-live="polite">
        <Outcome run={run} />
      </div>
      {different.map((item) => (
        <Difference key={`${item.destination}:${item.asset.id}`} run={run} item={item} />
      ))}
      <Section title="Details">
        <Facts
          items={[
            [
              "Destinations",
              run.scope.destinations === null ? (
                "All"
              ) : (
                <ul key="d">
                  {run.scope.destinations.map((id) => (
                    <li key={id}>
                      <DestinationLink id={id} />
                    </li>
                  ))}
                </ul>
              ),
            ],
            ["Assets", run.scope.assets === null ? "All" : run.scope.assets.map(symbolOf).join(", ")],
            ["Started by", <Actor key="w" actor={run.requested_by} />],
            ["Started", <TimeDisplay key="s" at={run.started_at} format="full" />],
            ...(run.finished_at
              ? [["Finished", <TimeDisplay key="f" at={run.finished_at} format="full" />] as const]
              : []),
            ...(run.snapshot_ledger === null
              ? []
              : [["Compared at ledger", run.snapshot_ledger.toLocaleString("en")] as const]),
          ]}
        />
      </Section>
      {run.items.length > 0 ? (
        <Section title="Everything compared">
          <DataTable
            label="Balances compared"
            columns={ITEM_COLUMNS}
            rows={run.items}
            rowKey={(item) => `${item.destination}:${item.asset.id}`}
          />
        </Section>
      ) : null}
      {run.asset_checks.length > 0 ? (
        <Section title="Does the ledger add up?">
          <p className="text-secondary">
            What all your destinations hold must equal what you owe customers plus what is in suspense, minus outflows.
            This covers every destination, whatever the run compared.
          </p>
          {run.asset_checks.map((check) => (
            <AssetCheck key={check.asset.id} check={check} />
          ))}
        </Section>
      ) : null}
    </div>
  );
}

export function ReconciliationRunPage({ id }: { id: string }) {
  const { client } = useShell();
  const refresh = useRefresh();
  const query = useApiQuery(["reconciliation-run", id], () => unwrap(getReconciliationRun({ client, path: { id } })), {
    refetchInterval: (current) => (current.state.data?.status === "running" ? RUNNING_POLL_MS : false),
  });
  // When it finishes while someone watches, the exception count in the menu follows at once.
  const running = query.data?.status === "running";
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !running) void refresh("open-exceptions", "exceptions", "reconciliation-runs");
    wasRunning.current = running;
  }, [running, refresh]);
  return (
    <RecordView query={query} noun="reconciliation run">
      {(run) => <RunRecord run={run} />}
    </RecordView>
  );
}
