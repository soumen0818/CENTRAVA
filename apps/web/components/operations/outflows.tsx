"use client";

import { getOutflow, listOutflows, type Outflow } from "@centrava/sdk/api";
import {
  AddressDisplay,
  AmountDisplay,
  Badge,
  type DataColumn,
  HashDisplay,
  StatusBadge,
  TimeDisplay,
} from "@centrava/ui/react";
import { useSearchParams } from "next/navigation";
import { unwrap } from "../../lib/api-problem";
import { type FilterName, readCursor, readFilters, toApiFilters } from "../../lib/list-filters";
import { useShell } from "../shell/shell-context";
import { FilterBar, type FilterField } from "./filter-bar";
import {
  CopyJson,
  Deliveries,
  DestinationLink,
  EvidencePanel,
  LedgerEntry,
  RecordLink,
  RelatedExceptions,
  Section,
  useDeliveries,
  usePath,
} from "./movement-parts";
import { Facts, ListView, PageHeader, RecordView, StaleData } from "./page-parts";
import { LIVE_POLL_MS, useApiQuery, useAssets, useDestinations } from "./queries";

const KINDS: Record<Outflow["kind"], { label: string; meaning: string }> = {
  transfer: { label: "Transfer", meaning: "Sent to another address." },
  burn: { label: "Burn", meaning: "Destroyed by the destination itself." },
  clawback: { label: "Clawback", meaning: "Taken back by the asset's issuer." },
};

const CLASSIFICATIONS: Record<Outflow["classification_status"], string> = {
  unclassified: "Not explained yet",
  customer_withdrawal: "Customer withdrawal",
  treasury: "Treasury",
  refund: "Refund",
};

function Receiver({ outflow }: { outflow: Outflow }) {
  if (outflow.internal_transfer_to) {
    return (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        <DestinationLink id={outflow.internal_transfer_to} />
        <Badge>Your own</Badge>
      </span>
    );
  }
  return outflow.to === null ? <span className="text-secondary">Nobody</span> : <AddressDisplay address={outflow.to} />;
}

const FILTERS: readonly FilterName[] = [
  "kind",
  "destination",
  "asset",
  "transaction_hash",
  "from",
  "to",
  "ledger_from",
  "ledger_to",
];

export function OutflowsPage() {
  const { client } = useShell();
  const path = usePath();
  const params = useSearchParams();
  const filters = readFilters(params, FILTERS);
  const cursor = readCursor(params, "out");
  const destinations = useDestinations().list;
  const assets = useAssets();
  const query = useApiQuery(
    ["outflows", filters.values, cursor],
    () => {
      const { kind, ...rest } = toApiFilters(filters.values);
      const { status: _status, ...shared } = rest;
      return unwrap(
        listOutflows({
          client,
          query: {
            ...shared,
            ...(kind ? { kind: kind as Outflow["kind"] } : {}),
            ...(cursor ? { starting_after: cursor } : {}),
          },
        }),
      );
    },
    { keepPrevious: true, refetchInterval: cursor ? false : LIVE_POLL_MS },
  );

  const fields: FilterField[] = [
    {
      kind: "select",
      name: "kind",
      label: "Kind",
      options: Object.entries(KINDS).map(([value, { label }]) => [value, label] as const),
    },
    { kind: "select", name: "asset", label: "Asset", options: assets.map((a) => [a.id, a.symbol] as const) },
    {
      kind: "select",
      name: "destination",
      label: "From destination",
      options: destinations.map((d) => [d.id, d.label] as const),
    },
    { kind: "date", name: "from", label: "From (UTC)" },
    { kind: "date", name: "to", label: "To (UTC)" },
  ];
  const moreFields: FilterField[] = [
    {
      kind: "text",
      name: "ledger_from",
      label: "From ledger",
      inputMode: "numeric",
      pattern: "[1-9][0-9]{0,9}",
      hint: "A ledger number",
    },
    {
      kind: "text",
      name: "ledger_to",
      label: "To ledger",
      inputMode: "numeric",
      pattern: "[1-9][0-9]{0,9}",
      hint: "A ledger number",
    },
    {
      kind: "text",
      name: "transaction_hash",
      label: "Transaction hash",
      pattern: "[0-9a-fA-F]{64}",
      hint: "64 letters a–f and digits",
    },
  ];
  const columns: [DataColumn<Outflow>, ...DataColumn<Outflow>[]] = [
    {
      id: "recorded",
      header: "Recorded",
      cell: (outflow) => (
        <RecordLink href={path(`outflows/${outflow.id}`)}>
          <span className="sr-only">Outflow, </span>
          <TimeDisplay at={outflow.created_at} className="whitespace-nowrap" />
        </RecordLink>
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
    { id: "kind", header: "Kind", cell: ({ kind }) => KINDS[kind].label },
    { id: "to", header: "To", hideBelow: "md", cell: (outflow) => <Receiver outflow={outflow} /> },
    { id: "from", header: "From", hideBelow: "lg", cell: ({ destination }) => <DestinationLink id={destination} /> },
    {
      id: "classification",
      header: "Reason",
      hideBelow: "lg",
      cell: (outflow) =>
        outflow.internal_transfer_to ? "Internal transfer" : CLASSIFICATIONS[outflow.classification_status],
    },
    {
      id: "transaction",
      header: "Transaction",
      hideBelow: "xl",
      cell: ({ transaction_hash }) => <HashDisplay hash={transaction_hash} />,
    },
  ];
  const filtered = Object.keys(filters.values).length > 0;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Outflows"
        description="Tokens that left your destinations, newest first. Centrava only records them: it can never move your funds."
      />
      <StaleData />
      <FilterBar
        fields={fields}
        moreFields={moreFields}
        filters={filters}
        resolve={async (typed) => ({
          ...typed,
          ...(typed["transaction_hash"] ? { transaction_hash: typed["transaction_hash"].toLowerCase() } : {}),
        })}
      />
      <ListView
        label="Outflows"
        query={query}
        columns={columns}
        empty={
          filtered
            ? { title: "No outflows match", description: "Change or clear the filters to see more." }
            : {
                title: "No outflows yet",
                description: "When you withdraw from a vault with your own key, the outflow appears here by itself.",
              }
        }
      />
    </div>
  );
}

function OutflowRecord({ outflow }: { outflow: Outflow }) {
  const deliveries = useDeliveries({ outflow: outflow.id });
  const { asset } = outflow;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3">
            <span>Outflow of</span>
            <AmountDisplay raw={outflow.amount} decimals={asset.decimals} asset={asset.symbol} />
          </span>
        }
        description={<span className="font-mono text-code break-all">{outflow.id}</span>}
        actions={<CopyJson value={outflow} />}
      />
      <StaleData />
      <Section title="Details">
        <Facts
          items={[
            ["Kind", `${KINDS[outflow.kind].label}. ${KINDS[outflow.kind].meaning}`],
            ["From", <DestinationLink key="f" id={outflow.destination} />],
            ["To", <Receiver key="t" outflow={outflow} />],
            [
              "Reason",
              outflow.internal_transfer_to ? "Internal transfer" : CLASSIFICATIONS[outflow.classification_status],
            ],
            ["Reconciliation", <StatusBadge key="r" kind="reconciliation" status={outflow.reconciliation_status} />],
            [
              `Confirmed in ledger ${outflow.ledger}`,
              <TimeDisplay key="l" at={outflow.ledger_closed_at} format="full" />,
            ],
            ["Recorded", <TimeDisplay key="c" at={outflow.created_at} format="full" />],
            [
              "Transaction",
              <HashDisplay
                key="h"
                hash={outflow.transaction_hash}
                explorerUrl={outflow.evidence?.explorer_url ?? null}
              />,
            ],
          ]}
        />
      </Section>
      <RelatedExceptions subject={{ outflow: outflow.id }} />
      <Section title="Ledger entry">
        {outflow.journal_entry !== null && typeof outflow.journal_entry === "object" ? (
          <LedgerEntry entry={outflow.journal_entry} />
        ) : (
          <p className="text-secondary">
            {outflow.journal_entry === null
              ? "This outflow was not added to the ledger."
              : "Your role cannot see ledger entries."}
          </p>
        )}
      </Section>
      <Section title="Webhook deliveries">
        <Deliveries query={deliveries} />
      </Section>
      {outflow.evidence ? (
        <Section title="Evidence on the network">
          <EvidencePanel evidence={outflow.evidence} ledger={outflow.ledger} />
        </Section>
      ) : null}
    </div>
  );
}

export function OutflowPage({ id }: { id: string }) {
  const { client, permissions } = useShell();
  const query = useApiQuery(["outflow", id], () =>
    unwrap(
      getOutflow({
        client,
        path: { id },
        query: {
          "expand[]": ["evidence" as const, ...(permissions.has("ledger:read") ? (["journal_entry"] as const) : [])],
        },
      }),
    ),
  );
  return (
    <RecordView query={query} noun="outflow">
      {(outflow) => <OutflowRecord outflow={outflow} />}
    </RecordView>
  );
}
