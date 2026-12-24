"use client";

import {
  type Deposit,
  type DepositTotal,
  listDeposits,
  listDepositTotals,
  listOutflows,
  listWebhookDeliveries,
  type Outflow,
} from "@centrava/sdk/api";
import {
  AmountDisplay,
  Badge,
  cn,
  type DataColumn,
  DataTable,
  DataTableSkeleton,
  EmptyState,
  StatCard,
  StatusBadge,
  TimeDisplay,
} from "@centrava/ui/react";
import { Activity } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { unwrap } from "../../lib/api-problem";
import { SetupCard } from "../setup/setup-card";
import { useShell } from "../shell/shell-context";
import { DestinationLink, RecordLink, usePath } from "./movement-parts";
import { PageHeader, QueryError, StaleData } from "./page-parts";
import { LIVE_POLL_MS, useApiQuery, useOpenExceptions } from "./queries";
import { RunReconciliation, useLastRun } from "./reconciliation";

const PERIODS = {
  "24h": { days: 1, label: "24 hours" },
  "7d": { days: 7, label: "7 days" },
  "30d": { days: 30, label: "30 days" },
};
type Period = keyof typeof PERIODS;

const since = (period: Period) => new Date(Date.now() - PERIODS[period].days * 86_400_000).toISOString();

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
            "rounded-badge px-3 py-1 text-label text-secondary hover:text-primary",
            key === period && "bg-surface text-primary",
          )}
        >
          {PERIODS[key].label}
        </Link>
      ))}
    </nav>
  );
}

/** One line per asset: different assets are never added together. */
function CreditedAmounts({ totals }: { totals: readonly DepositTotal[] }) {
  const credited = totals.filter((total) => total.status === "credited");
  if (credited.length === 0) return "None";
  return (
    <ul>
      {credited.map(({ asset, amount }) => (
        <li key={asset.id}>
          <AmountDisplay raw={amount} decimals={asset.decimals} asset={asset.symbol} precision="trimmed" />
        </li>
      ))}
    </ul>
  );
}

const count = (totals: readonly DepositTotal[], status?: DepositTotal["status"]) =>
  totals
    .filter((total) => status === undefined || total.status === status)
    .reduce((sum, total) => sum + total.count, 0)
    .toLocaleString("en");

function Totals({ period }: { period: Period }) {
  const { client, permissions } = useShell();
  const path = usePath();
  const exceptions = useOpenExceptions();
  const totals = useApiQuery(
    ["deposit-totals", period],
    async () => (await unwrap(listDepositTotals({ client, query: { "created[gte]": since(period) } }))).data,
    { enabled: permissions.has("deposits:read"), refetchInterval: LIVE_POLL_MS },
  );
  const failing = useApiQuery(
    ["failing-deliveries", period],
    () =>
      unwrap(
        listWebhookDeliveries({
          client,
          query: { status: ["failed_retrying", "failed", "dead"], "created[gte]": since(period), limit: "100" },
        }),
      ),
    { enabled: permissions.has("webhooks:read"), refetchInterval: 60_000 },
  );
  const covers = `Last ${PERIODS[period].label}`;
  if (totals.isError && totals.data === undefined) {
    return <QueryError error={totals.error} onRetry={() => void totals.refetch()} />;
  }
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {permissions.has("deposits:read") ? (
        <>
          <StatCard label="Credited" value={totals.data && <CreditedAmounts totals={totals.data} />} detail={covers} />
          <StatCard
            label="Deposits"
            value={totals.data && count(totals.data)}
            detail={<RecordLink href={path("deposits")}>All deposits</RecordLink>}
          />
          <StatCard
            label="Unmatched"
            value={totals.data && count(totals.data, "unmatched")}
            detail={<RecordLink href={path("deposits?status=unmatched")}>Unmatched deposits</RecordLink>}
          />
        </>
      ) : null}
      {permissions.has("exceptions:read") ? (
        <StatCard
          label="Open exceptions"
          value={exceptions ?? undefined}
          detail={<RecordLink href={path("exceptions")}>Things that need someone</RecordLink>}
        />
      ) : null}
      {permissions.has("reconciliation:read") ? <LastReconciliation /> : null}
      {permissions.has("webhooks:read") ? (
        <StatCard
          label="Webhooks not delivered"
          value={
            failing.data
              ? failing.data.has_more
                ? "100+"
                : String(failing.data.data.length)
              : failing.isError
                ? "Unknown"
                : undefined
          }
          detail={<RecordLink href={path("developers/webhooks")}>{`${covers}: webhooks`}</RecordLink>}
        />
      ) : null}
    </div>
  );
}

/** The newest run's result, whatever the period. */
function LastReconciliation() {
  const path = usePath();
  const { data: run, isError } = useLastRun();
  return (
    <StatCard
      label="Last reconciliation"
      value={
        run ? (
          <StatusBadge kind="reconciliationRun" status={run.status} />
        ) : run === null ? (
          "None yet"
        ) : isError ? (
          "Unknown"
        ) : undefined
      }
      detail={
        <RecordLink href={path(run ? `reconciliation/${run.id}` : "reconciliation")}>
          {run ? (
            <>
              Started <TimeDisplay at={run.started_at} />
            </>
          ) : (
            "Reconciliation"
          )}
        </RecordLink>
      }
    />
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
  const { environment } = useShell();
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
      <Totals period={period} />
      <RecentActivity />
    </div>
  );
}
