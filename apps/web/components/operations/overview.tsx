"use client";

import {
  type Deposit,
  type DepositTotal,
  getReconciliationRun,
  listDeposits,
  listDepositTotals,
  listOutflows,
  listWebhookDeliveries,
  type Outflow,
  type ReconciliationRun,
} from "@centrava/sdk/api";
import {
  AmountDisplay,
  Badge,
  Card,
  cn,
  type DataColumn,
  DataTable,
  DataTableSkeleton,
  EmptyState,
  Select,
  Skeleton,
  StatusBadge,
  TimeDisplay,
} from "@centrava/ui/react";
import { Activity, ArrowRight, CircleCheck } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { type ReactNode, useState } from "react";
import { unwrap } from "../../lib/api-problem";
import { barStarts, PERIODS, type Period, toBars } from "../../lib/deposit-chart";
import { EXCEPTION_TYPES } from "../../lib/exception-types";
import { SetupCard } from "../setup/setup-card";
import { useShell } from "../shell/shell-context";
import { DepositChart } from "./deposit-chart";
import { DestinationLink, RecordLink, usePath } from "./movement-parts";
import { PageHeader, QueryError, StaleData } from "./page-parts";
import { LIVE_POLL_MS, useApiQuery, useExceptionQueue, useOpenExceptions } from "./queries";
import { RunReconciliation, useLastRun } from "./reconciliation";

function PeriodPicker({ period }: { period: Period }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Period" className="flex rounded-control border border-subtle bg-elevated p-0.5">
      {(Object.keys(PERIODS) as Period[]).map((key) => (
        <Link
          key={key}
          href={`${pathname}?period=${key}`}
          aria-current={key === period ? "true" : undefined}
          className={cn(
            "flex h-7.5 items-center rounded-badge px-3 text-label text-secondary hover:text-primary",
            key === period && "bg-surface text-primary shadow-popover",
          )}
        >
          {PERIODS[key].label}
        </Link>
      ))}
    </nav>
  );
}

const count = (totals: readonly DepositTotal[], status?: DepositTotal["status"]) =>
  totals
    .filter((total) => status === undefined || total.status === status)
    .reduce((sum, total) => sum + total.count, 0)
    .toLocaleString("en");

/** What was credited, one entry per asset: different assets are never added together. */
function creditedByAsset(totals: readonly DepositTotal[]) {
  const assets = new Map<string, { asset: DepositTotal["asset"]; amount: bigint; totals: DepositTotal[] }>();
  for (const total of totals) {
    if (total.status !== "credited") continue;
    const entry = assets.get(total.asset.id) ?? { asset: total.asset, amount: 0n, totals: [] };
    entry.amount += BigInt(total.amount);
    entry.totals.push(total);
    assets.set(total.asset.id, entry);
  }
  return [...assets.values()];
}

function Figure({ label, value, link }: { label: string; value: ReactNode | undefined; link: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <h3 className="text-label font-normal text-secondary">{label}</h3>
      <div className="text-section tabular-nums">{value ?? <Skeleton className="h-6 w-10" />}</div>
      <p className="text-label font-normal">{link}</p>
    </div>
  );
}

function Credited({ period }: { period: Period }) {
  const { client } = useShell();
  const path = usePath();
  const starts = barStarts(period, Date.now());
  const from = new Date(starts[0] as number).toISOString();
  const [chosen, setChosen] = useState<string | null>(null);
  const query = useApiQuery(
    ["deposit-totals", period, from],
    async () =>
      (await unwrap(listDepositTotals({ client, query: { "created[gte]": from, interval: PERIODS[period].interval } })))
        .data,
    { refetchInterval: LIVE_POLL_MS },
  );
  const totals = query.data;
  if (query.isError && totals === undefined) {
    return <QueryError error={query.error} onRetry={() => void query.refetch()} />;
  }
  const credited = creditedByAsset(totals ?? []);
  const current = credited.find(({ asset }) => asset.id === chosen) ?? credited[0];
  return (
    <Card className="gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-label text-secondary">Credited to customers</h2>
          {totals === undefined ? (
            <Skeleton className="h-9 w-48" />
          ) : credited.length === 0 ? (
            <p className="text-display">None</p>
          ) : (
            <ul className="flex flex-wrap gap-x-8 gap-y-1">
              {credited.map(({ asset, amount }) => (
                <li key={asset.id} className={credited.length > 2 ? "text-section" : "text-display"}>
                  <AmountDisplay
                    raw={amount.toString()}
                    decimals={asset.decimals}
                    asset={asset.symbol}
                    precision="trimmed"
                    className="font-semibold"
                  />
                </li>
              ))}
            </ul>
          )}
          <p className="text-secondary">Last {PERIODS[period].label}</p>
        </div>
        {credited.length > 1 && current ? (
          <Select
            aria-label="Asset in the chart"
            className="h-8 w-auto"
            value={current.asset.id}
            onChange={(event) => setChosen(event.target.value)}
          >
            {credited.map(({ asset }) => (
              <option key={asset.id} value={asset.id}>
                {asset.symbol}
              </option>
            ))}
          </Select>
        ) : null}
      </div>
      {totals === undefined ? (
        <Skeleton className="h-52 w-full" />
      ) : current ? (
        <DepositChart bars={toBars(starts, current.totals)} period={period} asset={current.asset} />
      ) : (
        <p className="border-t border-subtle pt-4 text-secondary">
          Deposits credited in this period are shown here by {PERIODS[period].interval}.
        </p>
      )}
      <div className="grid grid-cols-2 gap-4 border-t border-subtle pt-4">
        <Figure
          label="Deposits"
          value={totals && count(totals)}
          link={<RecordLink href={path("deposits")}>All deposits</RecordLink>}
        />
        <Figure
          label="Unmatched"
          value={totals && count(totals, "unmatched")}
          link={<RecordLink href={path("deposits?status=unmatched")}>Unmatched deposits</RecordLink>}
        />
      </div>
    </Card>
  );
}

/** Both sides of the last comparison, per asset, over every balance it covered. */
function ComparedTotals({ run }: { run: ReconciliationRun }) {
  const { client } = useShell();
  const { data } = useApiQuery(["reconciliation-run", run.id, "compared"], () =>
    unwrap(getReconciliationRun({ client, path: { id: run.id } })),
  );
  if (data === undefined) return <Skeleton className="h-20 w-full" />;
  const sums = new Map<string, { asset: (typeof data.items)[number]["asset"]; network: bigint; ledger: bigint }>();
  for (const { asset, onchain_balance, ledger_balance } of data.items) {
    const sum = sums.get(asset.id) ?? { asset, network: 0n, ledger: 0n };
    sum.network += BigInt(onchain_balance.amount);
    sum.ledger += BigInt(ledger_balance.amount);
    sums.set(asset.id, sum);
  }
  return [...sums.values()].slice(0, 3).map(({ asset, network, ledger }) => {
    const money = (amount: bigint) => (
      <AmountDisplay raw={amount.toString()} decimals={asset.decimals} asset={asset.symbol} />
    );
    return (
      <dl key={asset.id} className="grid grid-cols-[1fr_auto] items-baseline gap-y-2">
        <dt className="text-secondary">On the network</dt>
        <dd className="text-right">{money(network)}</dd>
        <dt className="text-secondary">In the ledger</dt>
        <dd className="text-right">{money(ledger)}</dd>
        <dt className="border-t border-medium pt-2 font-medium">Difference</dt>
        <dd className="border-t border-medium pt-2 text-right">
          {/* The accountant's double line: these two were compared, to the last unit. */}
          <span className="border-b-[3px] border-double border-[var(--text-primary)] pb-0.5">
            {money(network - ledger)}
          </span>
        </dd>
      </dl>
    );
  });
}

/** The newest run's result, whatever the period. */
function LastReconciliation() {
  const path = usePath();
  const { data: run, isError } = useLastRun();
  const compared = run?.status === "matched" || run?.status === "discrepancy";
  return (
    <Card>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-section">Last reconciliation</h2>
        {run ? <StatusBadge kind="reconciliationRun" status={run.status} /> : null}
      </div>
      {run && compared ? <ComparedTotals run={run} /> : null}
      {run && !compared ? (
        <p className="text-secondary">
          {run.status === "running" ? "Comparing the network with the ledger…" : "Nothing was compared in this run."}
        </p>
      ) : null}
      {run === null ? (
        <p className="text-secondary">
          Not compared yet. A reconciliation checks that the network holds exactly what the ledger says.
        </p>
      ) : null}
      {run === undefined ? (
        isError ? (
          <p className="text-secondary">The result could not be loaded.</p>
        ) : (
          <Skeleton className="h-20 w-full" />
        )
      ) : null}
      {run ? (
        <p className="text-label font-normal">
          <RecordLink href={path(`reconciliation/${run.id}`)}>
            Compared <TimeDisplay at={run.started_at} />
          </RecordLink>
        </p>
      ) : null}
    </Card>
  );
}

const DOT = { critical: "bg-danger", warning: "bg-warning", info: "bg-[var(--border-strong)]" } as const;
const QUEUE_LENGTH = 4;

/** The work list: open exceptions, newest first, and webhooks that did not arrive. */
function NeedsSomeone({ period }: { period: Period }) {
  const { client, permissions } = useShell();
  const path = usePath();
  const seesExceptions = permissions.has("exceptions:read");
  const seesWebhooks = permissions.has("webhooks:read");
  const queue = useExceptionQueue();
  const open = useOpenExceptions();
  const from = new Date(barStarts(period, Date.now())[0] as number).toISOString();
  const failing = useApiQuery(
    ["failing-deliveries", period, from],
    () =>
      unwrap(
        listWebhookDeliveries({
          client,
          query: { status: ["failed_retrying", "failed", "dead"], "created[gte]": from, limit: "100" },
        }),
      ),
    { enabled: seesWebhooks, refetchInterval: 60_000 },
  );
  const undelivered = failing.data?.data.length ?? 0;
  const loading = (seesExceptions && queue.isPending) || (seesWebhooks && failing.isPending);
  const failed = (seesExceptions && queue.isError) || (seesWebhooks && failing.isError);
  const newest = queue.data?.data.slice(0, QUEUE_LENGTH) ?? [];
  const nothing = !loading && !failed && newest.length === 0 && undelivered === 0;
  return (
    <Card className="gap-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-section">Needs someone</h2>
        {open !== null && open !== "0" ? (
          <Link
            href={path("exceptions")}
            className="inline-flex items-center gap-1 rounded-badge text-label text-info hover:underline"
          >
            {open === "1" ? "1 exception" : `${open} exceptions`}
            <ArrowRight aria-hidden="true" className="size-3.5" />
          </Link>
        ) : null}
      </div>
      {loading ? <Skeleton className="h-16 w-full" /> : null}
      {failed ? <p className="text-secondary">Part of this list could not be loaded. It is asked for again.</p> : null}
      {nothing ? (
        <p className="flex items-center gap-2 text-secondary">
          <CircleCheck aria-hidden="true" className="size-4 text-success" />
          Nothing needs attention.
        </p>
      ) : null}
      {newest.length > 0 || undelivered > 0 ? (
        <ul className="-mx-2 flex flex-col">
          {newest.map((exception) => (
            <li key={exception.id}>
              <Link
                href={path(`exceptions/${exception.id}`)}
                className="flex gap-2.5 rounded-control px-2 py-2 hover:bg-elevated"
              >
                <span
                  aria-hidden="true"
                  className={cn("mt-1.5 size-2 shrink-0 rounded-full", DOT[exception.severity])}
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-label">{EXCEPTION_TYPES[exception.type].label}</span>
                  <span className="block truncate text-caption font-normal text-secondary">{exception.title}</span>
                </span>
                <TimeDisplay
                  at={exception.opened_at}
                  className="shrink-0 text-caption font-normal whitespace-nowrap text-secondary"
                />
              </Link>
            </li>
          ))}
          {undelivered > 0 ? (
            <li>
              <Link
                href={path("developers/webhooks")}
                className="flex gap-2.5 rounded-control px-2 py-2 hover:bg-elevated"
              >
                <span aria-hidden="true" className="mt-1.5 size-2 shrink-0 rounded-full bg-warning" />
                <span className="min-w-0 flex-1">
                  <span className="block text-label">Webhooks not delivered</span>
                  <span className="block text-caption font-normal text-secondary">
                    {failing.data?.has_more ? "100+" : undelivered} in the last {PERIODS[period].label}
                  </span>
                </span>
              </Link>
            </li>
          ) : null}
        </ul>
      ) : null}
    </Card>
  );
}

type Movement = Deposit | Outflow;

function RecentActivity() {
  const { client, permissions } = useShell();
  const path = usePath();
  const query = useApiQuery(
    ["recent"],
    async (): Promise<Movement[]> => {
      const limit = "8";
      const [deposits, outflows] = await Promise.all([
        permissions.has("deposits:read") ? unwrap(listDeposits({ client, query: { limit } })) : { data: [] },
        permissions.has("outflows:read") ? unwrap(listOutflows({ client, query: { limit } })) : { data: [] },
      ]);
      return [...deposits.data, ...outflows.data].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 8);
    },
    { refetchInterval: LIVE_POLL_MS },
  );
  const columns: [DataColumn<Movement>, ...DataColumn<Movement>[]] = [
    {
      id: "what",
      header: "What",
      cell: (m) => (
        <>
          <RecordLink href={path(`${m.object}s/${m.id}`)}>{m.object === "deposit" ? "Deposit" : "Outflow"}</RecordLink>
          <TimeDisplay at={m.created_at} className="block w-fit text-caption text-secondary md:hidden" />
        </>
      ),
    },
    {
      id: "amount",
      header: "Amount",
      align: "end",
      cell: ({ amount, asset }) => (
        <AmountDisplay raw={amount} decimals={asset.decimals} asset={asset.symbol} precision="trimmed" />
      ),
    },
    {
      id: "status",
      header: "Status",
      cell: (m) =>
        m.object === "deposit" ? <StatusBadge kind="deposit" status={m.status} /> : <Badge>Recorded</Badge>,
    },
    { id: "where", header: "Destination", hideBelow: "md", cell: (m) => <DestinationLink id={m.destination} /> },
    {
      id: "when",
      header: "Recorded",
      hideBelow: "md",
      cell: (m) => <TimeDisplay at={m.created_at} className="whitespace-nowrap" />,
    },
  ];
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-section">Recent activity</h2>
      {query.isPending ? <DataTableSkeleton label="recent activity" /> : null}
      {query.isError ? <QueryError error={query.error} onRetry={() => void query.refetch()} /> : null}
      {query.data?.length === 0 ? (
        <EmptyState
          icon={<Activity />}
          title="Nothing has happened yet"
          description="Deposits to your destinations and tokens leaving them will appear here."
        />
      ) : null}
      {query.data && query.data.length > 0 ? (
        <DataTable label="Recent activity" columns={columns} rows={query.data} rowKey={(m) => m.id} />
      ) : null}
    </section>
  );
}

export function OverviewPage() {
  const { environment, permissions } = useShell();
  const sees = permissions.has("deposits:read");
  const aside = ["reconciliation:read", "exceptions:read", "webhooks:read"].some((p) => permissions.has(p));
  const requested = useSearchParams().get("period");
  const period: Period = requested !== null && Object.hasOwn(PERIODS, requested) ? (requested as Period) : "7d";
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Overview"
        actions={
          <>
            <PeriodPicker period={period} />
            <RunReconciliation variant="secondary" />
          </>
        }
      />
      <StaleData />
      {environment === "testnet" ? <SetupCard /> : null}
      <div
        className={cn(
          "grid grid-cols-[minmax(0,1fr)] items-start gap-5",
          sees && aside && "xl:grid-cols-[minmax(0,1fr)_22rem]",
        )}
      >
        {sees ? <Credited period={period} /> : null}
        {aside ? (
          <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 md:max-xl:grid-cols-[repeat(2,minmax(0,1fr))]">
            {permissions.has("reconciliation:read") ? <LastReconciliation /> : null}
            {permissions.has("exceptions:read") || permissions.has("webhooks:read") ? (
              <NeedsSomeone period={period} />
            ) : null}
          </div>
        ) : null}
      </div>
      <RecentActivity />
    </div>
  );
}
