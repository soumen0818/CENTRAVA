"use client";

import { type DestinationBalance, listBalances } from "@centrava/sdk/api";
import { AmountDisplay, type DataColumn, DataTable, DataTableSkeleton, EmptyState } from "@centrava/ui/react";
import { Scale } from "lucide-react";
import { unwrap } from "../../lib/api-problem";
import { useShell } from "../shell/shell-context";
import { DestinationLink } from "./movement-parts";
import { PageHeader, QueryError, StaleData } from "./page-parts";
import { LIVE_POLL_MS, useApiQuery } from "./queries";

function Money({ of: { amount }, asset }: { of: { amount: string }; asset: DestinationBalance["asset"] }) {
  return <AmountDisplay raw={amount} decimals={asset.decimals} asset={asset.symbol} />;
}

const COLUMNS: [DataColumn<DestinationBalance>, ...DataColumn<DestinationBalance>[]] = [
  { id: "destination", header: "Destination", cell: (b) => <DestinationLink id={b.destination} /> },
  // Every amount names its asset too, so narrower screens lose nothing.
  { id: "asset", header: "Asset", hideBelow: "xl", cell: (b) => b.asset.symbol },
  {
    id: "holdings",
    header: "Held",
    align: "end",
    hideBelow: "md",
    cell: (b) => <Money of={b.holdings} asset={b.asset} />,
  },
  {
    id: "suspense",
    header: "In suspense",
    align: "end",
    hideBelow: "md",
    cell: (b) => <Money of={b.suspense} asset={b.asset} />,
  },
  {
    id: "outflow",
    header: "Unexplained outflows",
    align: "end",
    hideBelow: "md",
    cell: (b) => <Money of={b.unclassified_outflow} asset={b.asset} />,
  },
  {
    id: "amounts",
    header: "Amounts",
    align: "end",
    phoneOnly: true,
    cell: (b) => (
      <>
        <span className="block text-caption text-secondary">Held</span>
        <Money of={b.holdings} asset={b.asset} />
        <span className="block text-caption text-secondary">In suspense</span>
        <Money of={b.suspense} asset={b.asset} />
        <span className="block text-caption text-secondary">Unexplained outflows</span>
        <Money of={b.unclassified_outflow} asset={b.asset} />
      </>
    ),
  },
];

export function BalancesPage() {
  const { client } = useShell();
  const query = useApiQuery(["balances"], () => unwrap(listBalances({ client })), { refetchInterval: LIVE_POLL_MS });
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Balances"
        description="What each destination holds according to the ledger: deposits in, minus outflows."
      />
      <StaleData />
      {query.isError ? <QueryError error={query.error} onRetry={() => void query.refetch()} /> : null}
      {query.isPending ? <DataTableSkeleton label="balances" /> : null}
      {query.data && query.data.data.length === 0 ? (
        <EmptyState
          icon={<Scale />}
          title="No balances yet"
          description="A balance appears after the first deposit to a destination."
        />
      ) : null}
      {query.data && query.data.data.length > 0 ? (
        <>
          <DataTable
            label="Balances"
            columns={COLUMNS}
            rows={query.data.data}
            rowKey={(b) => `${b.destination}:${b.asset.id}`}
          />
          <p className="text-secondary">
            In suspense: deposits not matched to a customer yet. Unexplained outflows: tokens that left without a
            recorded reason. These figures come from Centrava's ledger, not from the network. Comparing the two is
            reconciliation.
          </p>
        </>
      ) : null}
    </div>
  );
}
