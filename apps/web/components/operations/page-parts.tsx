"use client";

import {
  Button,
  type DataColumn,
  DataTable,
  DataTableSkeleton,
  EmptyState,
  ErrorState,
  StaleDataNotice,
} from "@centrava/ui/react";
import type { UseQueryResult } from "@tanstack/react-query";
import { ChevronLeft, FileQuestionMark, Inbox, Lock } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import type { ReactNode } from "react";
import { ApiProblem } from "../../lib/api-problem";
import { findNavItem, shellPath } from "../../lib/navigation";
import { useIndexerStatus } from "../shell/indexer-health";
import { useShell } from "../shell/shell-context";

/** On a record's page: back to the list it belongs to. */
function BackToList() {
  const { organization, environment } = useShell();
  const subPath = usePathname().split("/").slice(3).join("/");
  const item = findNavItem(subPath);
  if (item === undefined || item.path === subPath) return null;
  return (
    <Link
      href={shellPath(organization.slug, environment, item.path)}
      className="-ml-1 inline-flex min-h-6 items-center gap-0.5 self-start rounded-badge pr-1 text-label text-secondary hover:text-primary"
    >
      <ChevronLeft aria-hidden="true" className="size-4" />
      {item.label}
    </Link>
  );
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-1">
        <BackToList />
        <h1 className="text-title">{title}</h1>
        {description ? <div className="text-secondary">{description}</div> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

/** The permission-limited state. The API refuses anyway; this explains it. */
export function RequirePermission({ permission, children }: { permission: string; children: ReactNode }) {
  if (useShell().permissions.has(permission)) return children;
  return (
    <EmptyState
      icon={<Lock />}
      title="Your role cannot open this page"
      description="Ask an owner or admin of your organization for access."
    />
  );
}

/** On every page that shows money: how old the data is while the indexer is not keeping up. */
export function StaleData() {
  const { data } = useIndexerStatus();
  if (data === undefined || data.status === "ok" || data.status === "idle") return null;
  if (data.processed_ledger === null || data.updated_at === null) return null;
  return <StaleDataNotice status={data.status} ledger={data.processed_ledger} asOf={new Date(data.updated_at)} />;
}

export function QueryError({ error, onRetry }: { error: Error; onRetry: () => void }) {
  if (error instanceof ApiProblem) {
    return <ErrorState message={error.message} requestId={error.requestId} onRetry={onRetry} />;
  }
  return <ErrorState message="Centrava could not be reached. Check your connection and try again." onRetry={onRetry} />;
}

/** A record's page: loading, not found, error, or the record. */
export function RecordView<T>({
  query,
  noun,
  children,
}: {
  query: UseQueryResult<T>;
  noun: string;
  children: (record: T) => ReactNode;
}) {
  if (query.data !== undefined) return children(query.data);
  if (query.isPending) return <DataTableSkeleton label={noun} />;
  if (query.error instanceof ApiProblem && query.error.status === 404) {
    return (
      <EmptyState
        icon={<FileQuestionMark />}
        title={`This ${noun} does not exist here`}
        description="Check the ID. It may belong to another organization or environment."
      />
    );
  }
  return <QueryError error={query.error as Error} onRetry={() => void query.refetch()} />;
}

export interface Page<T> {
  readonly data: readonly T[];
  readonly has_more: boolean;
  readonly next_cursor: string | null;
}

/** A list with its loading, error and empty states, and links to the next pages. */
export function ListView<T extends { id: string }>({
  label,
  query,
  columns,
  empty,
}: {
  label: string;
  query: UseQueryResult<Page<T>>;
  columns: readonly [DataColumn<T>, ...DataColumn<T>[]];
  empty: { title: string; description: ReactNode; action?: ReactNode };
}) {
  const pathname = usePathname();
  const params = useSearchParams();
  const cursor = params.get("starting_after");
  const pageHref = (next: string | null) => {
    const search = new URLSearchParams(params);
    if (next === null) search.delete("starting_after");
    else search.set("starting_after", next);
    const text = search.toString();
    return text === "" ? pathname : `${pathname}?${text}`;
  };

  if (query.isPending) return <DataTableSkeleton label={label} />;
  if (query.data === undefined) return <QueryError error={query.error as Error} onRetry={() => void query.refetch()} />;
  const { data, has_more, next_cursor } = query.data;
  const firstPage = (
    <Button asChild variant="secondary" size="sm">
      <Link href={pageHref(null)}>Back to newest</Link>
    </Button>
  );
  return (
    <div className="flex flex-col gap-3">
      {query.isError ? <QueryError error={query.error} onRetry={() => void query.refetch()} /> : null}
      {data.length > 0 ? (
        <DataTable
          label={label}
          columns={columns}
          rows={data}
          rowKey={(row) => row.id}
          busy={query.isPlaceholderData}
        />
      ) : cursor ? (
        <EmptyState icon={<Inbox />} title="No older records" description="You have reached the end of this list." />
      ) : (
        <EmptyState icon={<Inbox />} {...empty} />
      )}
      {cursor || has_more ? (
        <nav aria-label={`${label}: pages`} className="flex justify-end gap-2">
          {cursor ? firstPage : null}
          {has_more && next_cursor ? (
            <Button asChild variant="secondary" size="sm">
              <Link href={pageHref(next_cursor)}>Older</Link>
            </Button>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}

/** Label and value pairs on a record's page. */
export function Facts({ items }: { items: readonly (readonly [label: string, value: ReactNode])[] }) {
  return (
    <dl className="flex flex-col gap-x-6 gap-y-3 sm:grid sm:grid-cols-[12rem_1fr]">
      {items.map(([label, value]) => (
        <div key={label} className="flex flex-col gap-0.5 sm:contents">
          <dt className="text-secondary">{label}</dt>
          <dd className="min-w-0 break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
