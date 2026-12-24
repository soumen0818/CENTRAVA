"use client";

import {
  type Evidence,
  type JournalEntry,
  listExceptions,
  listWebhookDeliveries,
  type Posting,
  type WebhookDelivery,
} from "@centrava/sdk/api";
import {
  AddressDisplay,
  AmountDisplay,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CopyButton,
  type DataColumn,
  DataTable,
  Skeleton,
  StatusBadge,
  TimeDisplay,
} from "@centrava/ui/react";
import Link from "next/link";
import type { ReactNode } from "react";
import { unwrap } from "../../lib/api-problem";
import { shellPath } from "../../lib/navigation";
import { useShell } from "../shell/shell-context";
import { QueryError } from "./page-parts";
import { LIVE_POLL_MS, useApiQuery, useDestinations } from "./queries";

/** Links inside this organization and environment. */
export function usePath() {
  const { organization, environment } = useShell();
  return (path: string) => shellPath(organization.slug, environment, path);
}

/** Underlined, so that it does not depend on colour (WCAG 1.4.1), except in tables, where whole columns are links. */
export function RecordLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="text-info underline underline-offset-4 in-[table]:no-underline in-[table]:hover:underline"
    >
      {children}
    </Link>
  );
}

/** A destination's name, linked to its page. */
export function DestinationLink({ id }: { id: string }) {
  const path = usePath();
  const { nameOf } = useDestinations();
  return <RecordLink href={path(`developers/destinations/${id}`)}>{nameOf(id)}</RecordLink>;
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

/** The record exactly as the API returns it, for support and debugging. */
export function CopyJson({ value }: { value: unknown }) {
  return (
    <span className="inline-flex items-center gap-1 text-label text-secondary">
      JSON
      <CopyButton value={JSON.stringify(value, null, 2)} label="Copy as JSON" />
    </span>
  );
}

const ACCOUNT_NAMES: Record<Posting["account"]["type"], string> = {
  vault_holdings: "Held at",
  customer_liability: "Owed to customer",
  suspense: "Suspense",
  unclassified_outflow: "Unexplained outflows",
  treasury_out: "Treasury",
  adjustments: "Adjustments",
};

const isDebit = (posting: Posting) => !posting.amount.startsWith("-");

function PostingAmount({ posting }: { posting: Posting }) {
  // Debit and credit have their own columns, so neither needs a sign.
  return (
    <AmountDisplay
      raw={posting.amount.replace(/^-/, "")}
      decimals={posting.asset.decimals}
      asset={posting.asset.symbol}
    />
  );
}

/** The double-entry postings, and whether they balance (integer sum, per asset). */
export function LedgerEntry({ entry }: { entry: JournalEntry }) {
  const path = usePath();
  const sums = new Map<string, bigint>();
  for (const { asset, amount } of entry.postings) sums.set(asset.id, (sums.get(asset.id) ?? 0n) + BigInt(amount));
  const balanced = [...sums.values()].every((sum) => sum === 0n);
  const columns: [DataColumn<Posting>, ...DataColumn<Posting>[]] = [
    {
      id: "account",
      header: "Account",
      cell: ({ account }) => (
        <span className="flex flex-wrap gap-x-1.5">
          {ACCOUNT_NAMES[account.type]}
          {account.customer ? (
            <RecordLink href={path(`customers/${account.customer}`)}>Open customer</RecordLink>
          ) : null}
          {account.destination ? <DestinationLink id={account.destination} /> : null}
        </span>
      ),
    },
    {
      id: "debit",
      header: "Debit",
      align: "end",
      hideBelow: "md",
      cell: (p) => (isDebit(p) ? <PostingAmount posting={p} /> : null),
    },
    {
      id: "credit",
      header: "Credit",
      align: "end",
      hideBelow: "md",
      cell: (p) => (isDebit(p) ? null : <PostingAmount posting={p} />),
    },
    {
      id: "side",
      header: "Amount",
      align: "end",
      phoneOnly: true,
      cell: (p) => (
        <>
          <PostingAmount posting={p} />
          <span className="block text-caption text-secondary">{isDebit(p) ? "Debit" : "Credit"}</span>
        </>
      ),
    },
  ];
  return (
    <>
      <DataTable label="Ledger postings" columns={columns} rows={entry.postings} rowKey={(p) => p.account.id} />
      <p className={balanced ? "text-secondary" : "text-danger"} role={balanced ? undefined : "alert"}>
        {balanced
          ? "Debits and credits are equal. Entries are never changed; a correction is a new entry."
          : "Debits and credits are not equal. This should never happen: contact whoever runs this installation."}{" "}
        <span className="inline-flex items-center font-mono text-caption">
          {entry.id}
          <CopyButton value={entry.id} label="Copy entry ID" />
        </span>
      </p>
    </>
  );
}

/** The raw chain event, so anyone can check the record without trusting Centrava. */
export function EvidencePanel({ evidence, ledger }: { evidence: Evidence; ledger: number }) {
  const { chain_event: event, explorer_url } = evidence;
  const raw = [
    ...event.topics_xdr.map((xdr, i) => [`Topic ${i + 1}`, xdr] as const),
    ["Value", event.value_xdr] as const,
  ];
  return (
    <>
      <p className="text-secondary">
        The event the token contract emitted in ledger {ledger}.{" "}
        {explorer_url ? (
          <a
            href={explorer_url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-info underline underline-offset-4 in-[table]:no-underline in-[table]:hover:underline"
          >
            View the transaction in an explorer (new tab)
          </a>
        ) : (
          "This network has no public explorer."
        )}
      </p>
      <div className="flex flex-wrap items-center gap-x-2">
        <span className="text-secondary">Token contract</span>
        <AddressDisplay address={event.contract_id} />
        <span className="text-secondary">Event ID</span>
        <span className="font-mono text-code break-all">{event.event_id}</span>
      </div>
      <details>
        <summary className="w-fit cursor-pointer text-label">
          Raw event (XDR, decoder version {event.decoder_version})
        </summary>
        <dl className="mt-2 flex flex-col gap-2">
          {raw.map(([label, xdr]) => (
            <div key={label}>
              <dt className="flex items-center text-caption text-secondary">
                {label}
                <CopyButton value={xdr} label={`Copy ${label.toLowerCase()}`} />
              </dt>
              <dd className="font-mono text-code break-all">{xdr}</dd>
            </div>
          ))}
        </dl>
      </details>
    </>
  );
}

type Subject = { readonly deposit: string } | { readonly outflow: string };

/** Webhook deliveries of a record's events. Undefined data: loading, failed or not permitted. */
export function useDeliveries(subject: Subject) {
  const { client, permissions } = useShell();
  return useApiQuery(
    ["deliveries", subject],
    async () => (await unwrap(listWebhookDeliveries({ client, query: { ...subject, limit: "100" } }))).data,
    { enabled: permissions.has("webhooks:read"), refetchInterval: LIVE_POLL_MS },
  );
}

export function Deliveries({ query }: { query: ReturnType<typeof useDeliveries> }) {
  const allowed = useShell().permissions.has("webhooks:read");
  const path = usePath();
  if (!allowed) {
    return <p className="text-secondary">Only owners, admins and developers can see webhook deliveries.</p>;
  }
  if (query.isPending) return <Skeleton className="h-10 w-full" />;
  if (query.data === undefined) return <QueryError error={query.error as Error} onRetry={() => void query.refetch()} />;
  if (query.data.length === 0) {
    return <p className="text-secondary">Nothing was sent: no webhook endpoint listens for this event.</p>;
  }
  const columns: [DataColumn<WebhookDelivery>, ...DataColumn<WebhookDelivery>[]] = [
    {
      id: "event",
      header: "Event",
      cell: (d) => (
        <RecordLink href={path(`developers/webhooks/${d.endpoint}?delivery=${d.id}`)}>
          <span className="font-mono text-code">{d.event_type}</span>
        </RecordLink>
      ),
    },
    { id: "status", header: "Status", cell: (d) => <StatusBadge kind="webhookDelivery" status={d.status} /> },
    { id: "attempts", header: "Attempts", align: "end", cell: (d) => d.attempt_count },
    {
      id: "last",
      header: "Last attempt",
      hideBelow: "md",
      cell: (d) => (d.last_attempt_at ? <TimeDisplay at={d.last_attempt_at} /> : "Not sent yet"),
    },
  ];
  return <DataTable label="Webhook deliveries" columns={columns} rows={query.data} rowKey={(d) => d.id} />;
}

/** The exceptions about a record, open ones first. Renders nothing when there are none. */
export function RelatedExceptions({ subject }: { subject: Subject }) {
  const { client, permissions } = useShell();
  const path = usePath();
  const query = useApiQuery(
    ["exceptions", subject],
    async () => (await unwrap(listExceptions({ client, query: { ...subject, limit: "100" } }))).data,
    { enabled: permissions.has("exceptions:read") },
  );
  if (query.isError) return <QueryError error={query.error} onRetry={() => void query.refetch()} />;
  if (!query.data || query.data.length === 0) return null;
  return (
    <Section title="Exceptions">
      <ul className="flex flex-col gap-2">
        {query.data.map((exception) => (
          <li key={exception.id} className="flex flex-wrap items-center gap-2">
            <StatusBadge kind="exception" status={exception.status} />
            <RecordLink href={path(`exceptions/${exception.id}`)}>{exception.title}</RecordLink>
          </li>
        ))}
      </ul>
    </Section>
  );
}
