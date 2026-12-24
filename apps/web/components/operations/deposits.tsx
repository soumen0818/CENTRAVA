"use client";

import { type Customer, type Deposit, getCustomer, getDeposit, listCustomers, listDeposits } from "@centrava/sdk/api";
import { STATUS_VOCABULARY } from "@centrava/ui";
import {
  AddressDisplay,
  AmountDisplay,
  type DataColumn,
  EventTimeline,
  HashDisplay,
  StatusBadge,
  TimeDisplay,
  type TimelineStep,
} from "@centrava/ui/react";
import { useSearchParams } from "next/navigation";
import { ApiProblem, unwrap } from "../../lib/api-problem";
import {
  type FilterName,
  type FilterValues,
  isPublicId,
  readCursor,
  readFilters,
  toApiFilters,
} from "../../lib/list-filters";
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

const customerName = (customer: Deposit["customer"]) =>
  customer === null ? "Unknown" : typeof customer === "string" ? customer : customer.external_ref;

/** `customer` is an ID, or the object when expanded. */
function CustomerLink({ customer }: { customer: string | Customer }) {
  const path = usePath();
  const id = typeof customer === "string" ? customer : customer.id;
  return (
    <RecordLink href={path(`customers/${id}`)}>
      <span className="font-mono text-code break-all">{customerName(customer)}</span>
    </RecordLink>
  );
}

function useDepositColumns(show: { customer: boolean }): [DataColumn<Deposit>, ...DataColumn<Deposit>[]] {
  const path = usePath();
  return [
    {
      id: "recorded",
      header: "Recorded",
      cell: (deposit) => (
        <>
          <RecordLink href={path(`deposits/${deposit.id}`)}>
            <span className="sr-only">Deposit, </span>
            <TimeDisplay at={deposit.created_at} className="whitespace-nowrap" />
          </RecordLink>
          {show.customer ? (
            <span className="block font-mono text-caption break-all text-secondary md:hidden">
              {customerName(deposit.customer)}
            </span>
          ) : null}
        </>
      ),
    },
    ...(show.customer
      ? [
          {
            id: "customer",
            header: "Customer",
            hideBelow: "md" as const,
            cell: ({ customer }: Deposit) =>
              customer === null ? (
                <span className="text-secondary">Unknown</span>
              ) : (
                <CustomerLink customer={customer} />
              ),
          },
        ]
      : []),
    {
      id: "amount",
      header: "Amount",
      align: "end",
      cell: ({ amount, asset }) => (
        <AmountDisplay raw={amount} decimals={asset.decimals} asset={asset.symbol} precision="trimmed" />
      ),
    },
    { id: "status", header: "Status", cell: ({ status }) => <StatusBadge kind="deposit" status={status} /> },
    {
      id: "reconciliation",
      header: "Reconciliation",
      hideBelow: "xl",
      cell: ({ reconciliation_status }) => <StatusBadge kind="reconciliation" status={reconciliation_status} />,
    },
    {
      id: "destination",
      header: "Destination",
      hideBelow: "lg",
      cell: ({ destination }) => <DestinationLink id={destination} />,
    },
    {
      id: "transaction",
      header: "Transaction",
      hideBelow: "xl",
      cell: ({ transaction_hash }) => <HashDisplay hash={transaction_hash} />,
    },
  ];
}

const FILTERS: readonly FilterName[] = [
  "status",
  "customer",
  "deposit_address",
  "destination",
  "asset",
  "exception",
  "transaction_hash",
  "from",
  "to",
  "ledger_from",
  "ledger_to",
];

/** A page of deposits for these filters; new ones appear by themselves on the first page. */
function useDeposits(filters: FilterValues, cursor?: string) {
  const { client, permissions } = useShell();
  return useApiQuery(
    ["deposits", filters, cursor],
    () =>
      unwrap(
        listDeposits({
          client,
          query: {
            ...(toApiFilters(filters) as Omit<ReturnType<typeof toApiFilters>, "status">),
            ...(filters.status ? { status: filters.status as Deposit["status"] } : {}),
            ...(cursor ? { starting_after: cursor } : {}),
            ...(permissions.has("customers:read") ? { "expand[]": "customer" as const } : {}),
          },
        }),
      ),
    { keepPrevious: true, refetchInterval: cursor ? false : LIVE_POLL_MS },
  );
}

/** Deposits of one customer, on the customer's page. */
export function CustomerDeposits({ customer }: { customer: string }) {
  const cursor = readCursor(useSearchParams(), "dep");
  return (
    <ListView
      label="Deposits"
      query={useDeposits({ customer }, cursor)}
      columns={useDepositColumns({ customer: false })}
      empty={{ title: "No deposits yet", description: "Payments to this customer's deposit address will appear here." }}
    />
  );
}

export function DepositsPage() {
  const { client, environment, permissions } = useShell();
  const path = usePath();
  const params = useSearchParams();
  const filters = readFilters(params, FILTERS);
  const query = useDeposits(filters.values, readCursor(params, "dep"));
  const destinations = useDestinations().list;
  const assets = useAssets();

  // The URL holds the customer's Centrava ID; the form shows and accepts the business's own ID.
  const customerId = filters.values.customer;
  const shownCustomer = useApiQuery(
    ["customer-ref", customerId],
    async () => (await unwrap(getCustomer({ client, path: { id: customerId as string } }))).external_ref,
    { enabled: customerId !== undefined && permissions.has("customers:read") },
  ).data;

  const resolve = async (typed: Record<string, string>): Promise<FilterValues> => {
    const { customer, transaction_hash, ...rest } = typed;
    const next: FilterValues = { ...rest };
    if (transaction_hash) next.transaction_hash = transaction_hash.toLowerCase();
    if (!customer) return next;
    if (isPublicId(customer, "cus")) return { ...next, customer };
    const found = await unwrap(listCustomers({ client, query: { external_ref: customer, limit: "1" } })).catch(
      (cause) => {
        // 400: not a possible ID, so no customer can have it. Anything else is a real failure.
        if (cause instanceof ApiProblem && cause.status === 400) return { data: [] };
        throw new Error("The customer could not be looked up. Try again.");
      },
    );
    const [match] = found.data;
    if (match === undefined) throw new Error(`No customer has the ID “${customer}”.`);
    return { ...next, customer: match.id };
  };

  const fields: FilterField[] = [
    {
      kind: "select",
      name: "status",
      label: "Status",
      options: Object.entries(STATUS_VOCABULARY.deposit).map(([value, { label }]) => [value, label] as const),
    },
    { kind: "text", name: "customer", label: "Customer (your ID)" },
    { kind: "select", name: "asset", label: "Asset", options: assets.map((a) => [a.id, a.symbol] as const) },
    {
      kind: "select",
      name: "destination",
      label: "Destination",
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
    {
      kind: "text",
      name: "deposit_address",
      label: "Deposit address ID",
      pattern: "addr_[0-9a-z]{26}",
      hint: "An ID starting with addr_",
    },
    {
      kind: "text",
      name: "exception",
      label: "Exception ID",
      pattern: "exc_[0-9a-z]{26}",
      hint: "An ID starting with exc_",
    },
  ];
  const filtered = Object.keys(filters.values).length > 0;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Deposits" description="Every payment that arrived at your destinations, newest first." />
      <StaleData />
      <FilterBar
        fields={fields}
        moreFields={moreFields}
        filters={filters}
        shown={{ customer: shownCustomer ?? customerId }}
        resolve={resolve}
      />
      <ListView
        label="Deposits"
        query={query}
        columns={useDepositColumns({ customer: true })}
        empty={
          filtered
            ? { title: "No deposits match", description: "Change or clear the filters to see more." }
            : {
                title: "No deposits yet",
                description:
                  "A deposit appears here about 10 seconds after a payment to one of your deposit addresses.",
                ...(environment === "testnet"
                  ? { action: <RecordLink href={path("onboarding")}>Send a test deposit</RecordLink> }
                  : {}),
              }
        }
      />
    </div>
  );
}

export const UNMATCHED: Record<NonNullable<Deposit["unmatched_reason"]>, string> = {
  no_routing_id: "The payment named no customer: it was sent to the vault's own address, not to a deposit address.",
  unknown_routing_id: "The payment carried a routing ID that belongs to no customer on this destination.",
  address_disabled: "The deposit address it was sent to is disabled.",
  unsupported_memo_type: "The payment carried a kind of memo that cannot name a customer.",
};

const ROUTING: Record<Deposit["routing_kind"], string> = {
  u64: "Routing ID (a number inside the address)",
  text: "Text",
  bytes: "Bytes",
  none: "Nothing",
};

function timeline(deposit: Deposit, deliveredAt: string | null | undefined): TimelineStep[] {
  const posted = typeof deposit.journal_entry === "object" ? deposit.journal_entry : null;
  const steps: TimelineStep[] = [
    { id: "chain", title: `Confirmed in ledger ${deposit.ledger}`, state: "done", at: deposit.ledger_closed_at },
    { id: "recorded", title: "Recorded by Centrava", state: "done", at: deposit.created_at },
  ];
  if (deposit.unmatched_reason !== null) {
    steps.push({
      id: "unmatched",
      title: "Not matched to a customer",
      state: deposit.status === "unmatched" ? "problem" : "done",
      detail: UNMATCHED[deposit.unmatched_reason],
    });
  }
  if (deposit.status === "credited") {
    steps.push({
      id: "credited",
      title: "Credited",
      state: "done",
      at: posted?.created_at ?? null,
      detail: "Added to the customer's balance in the ledger.",
    });
  } else if (deposit.status === "unmatched") {
    steps.push({
      id: "suspense",
      title: "Held in suspense",
      state: "done",
      at: posted?.created_at ?? null,
      detail: "In the ledger, but in nobody's balance until someone reviews it.",
    });
  } else {
    steps.push({
      id: "failed",
      title: "Not added to the ledger",
      state: "problem",
      detail: "See the exception below.",
    });
  }
  // Undefined: no endpoint listens, or this member may not see deliveries.
  if (deliveredAt !== undefined) {
    steps.push({
      id: "webhook",
      title: deliveredAt === null ? "Webhook not delivered yet" : "Webhook delivered",
      state: deliveredAt === null ? "pending" : "done",
      at: deliveredAt,
    });
  }
  steps.push(
    deposit.reconciliation_status === "reconciled"
      ? { id: "reconciled", title: "Reconciled", state: "done" }
      : deposit.reconciliation_status === "discrepancy"
        ? { id: "reconciled", title: "Discrepancy found by reconciliation", state: "problem" }
        : { id: "reconciled", title: "Not yet reconciled", state: "pending" },
  );
  return steps;
}

function DepositRecord({ deposit }: { deposit: Deposit }) {
  const deliveries = useDeliveries({ deposit: deposit.id });
  const sent = deliveries.data ?? [];
  const delivered = sent
    .filter((d) => d.status === "succeeded" && d.last_attempt_at !== null)
    .map((d) => d.last_attempt_at as string)
    .sort()[0];
  const { asset } = deposit;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3">
            <span className="sr-only">Deposit of</span>
            <AmountDisplay raw={deposit.amount} decimals={asset.decimals} asset={asset.symbol} />
            <StatusBadge kind="deposit" status={deposit.status} />
          </span>
        }
        description={<span className="font-mono text-code break-all">{deposit.id}</span>}
        actions={<CopyJson value={deposit} />}
      />
      <StaleData />
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <Section title="What happened">
          <EventTimeline
            label="Deposit history"
            steps={timeline(deposit, sent.length === 0 ? undefined : (delivered ?? null))}
          />
        </Section>
        <Section title="Whose it is">
          <Facts
            items={[
              [
                "Customer",
                deposit.customer === null ? "Unknown" : <CustomerLink key="c" customer={deposit.customer} />,
              ],
              ["Destination", <DestinationLink key="d" id={deposit.destination} />],
              ["Paid to", <AddressDisplay key="t" address={deposit.to} />],
              [
                "Paid from",
                deposit.from === null ? "Minted by the issuer" : <AddressDisplay key="f" address={deposit.from} />,
              ],
              ["Payment carried", ROUTING[deposit.routing_kind]],
              ...(deposit.routing_value === null
                ? []
                : [
                    [
                      "Value",
                      <span key="v" className="font-mono text-code">
                        {deposit.routing_value}
                      </span>,
                    ] as const,
                  ]),
              [
                "Transaction",
                <HashDisplay
                  key="h"
                  hash={deposit.transaction_hash}
                  explorerUrl={deposit.evidence?.explorer_url ?? null}
                />,
              ],
            ]}
          />
        </Section>
      </div>
      <RelatedExceptions subject={{ deposit: deposit.id }} />
      <Section title="Ledger entry">
        {deposit.journal_entry !== null && typeof deposit.journal_entry === "object" ? (
          <LedgerEntry entry={deposit.journal_entry} />
        ) : (
          <p className="text-secondary">
            {deposit.journal_entry === null
              ? "This deposit was not added to the ledger."
              : "Your role cannot see ledger entries."}
          </p>
        )}
      </Section>
      <Section title="Webhook deliveries">
        <Deliveries query={deliveries} />
      </Section>
      {deposit.evidence ? (
        <Section title="Evidence on the network">
          <EvidencePanel evidence={deposit.evidence} ledger={deposit.ledger} />
        </Section>
      ) : null}
    </div>
  );
}

export function DepositPage({ id }: { id: string }) {
  const { client, permissions } = useShell();
  const query = useApiQuery(["deposit", id], () =>
    unwrap(
      getDeposit({
        client,
        path: { id },
        query: {
          "expand[]": [
            "evidence" as const,
            ...(permissions.has("customers:read") ? (["customer"] as const) : []),
            ...(permissions.has("ledger:read") ? (["journal_entry"] as const) : []),
          ],
        },
      }),
    ),
  );
  return (
    <RecordView query={query} noun="deposit">
      {(deposit) => <DepositRecord deposit={deposit} />}
    </RecordView>
  );
}
