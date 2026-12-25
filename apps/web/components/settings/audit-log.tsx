"use client";

import { type AuditLog, listApiKeys, listAuditLogs } from "@centrava/sdk/api";
import { type DataColumn, TimeDisplay } from "@centrava/ui/react";
import { useSearchParams } from "next/navigation";
import { unwrap } from "../../lib/api-problem";
import { AUDIT_ACTION_OPTIONS, AUDIT_ACTIONS, type AuditActionName } from "../../lib/audit-actions";
import { recordPath } from "../../lib/command-jump";
import { readCursor, readFilters, toApiFilters } from "../../lib/list-filters";
import { FilterBar } from "../operations/filter-bar";
import { RecordLink, usePath } from "../operations/movement-parts";
import { ListView, PageHeader } from "../operations/page-parts";
import { useApiQuery } from "../operations/queries";
import { useShell } from "../shell/shell-context";
import { useMembers } from "./members";

const ACTOR_KINDS: Record<AuditLog["actor"]["type"], string> = {
  user: "Member",
  api_key: "API key",
  system: "Centrava",
};

function Target({ target }: { target: AuditLog["target"] }) {
  const path = usePath();
  if (target === null) return null;
  const kind = target.type.replaceAll("_", " ");
  if (target.id === null) return kind;
  const page = recordPath(target.id);
  const id = <span className="font-mono text-code break-all">{target.id}</span>;
  return (
    <>
      <span className="block text-caption text-secondary">{kind}</span>
      {page === null ? id : <RecordLink href={path(page)}>{id}</RecordLink>}
    </>
  );
}

const asText = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

/** Everything the entry holds, for an investigation. Entries never hold secrets. */
function Details({ entry }: { entry: AuditLog }) {
  const facts: [string, string][] = [
    ...Object.entries(entry.metadata).map(([name, value]): [string, string] => [
      name.replaceAll("_", " "),
      asText(value),
    ]),
    ["environment", entry.environment ?? "whole organization"],
    ["IP address", entry.ip ?? "unknown"],
    ["browser or client", entry.user_agent ?? "unknown"],
    ["request", entry.request_id ?? "unknown"],
    ["entry", entry.id],
  ];
  return (
    <details>
      <summary className="w-fit cursor-pointer text-caption text-secondary">
        Details<span className="sr-only"> of {entry.id}</span>
      </summary>
      <div className="mt-1 text-caption md:hidden">
        <Target target={entry.target} />
      </div>
      <dl className="mt-1 flex max-w-xl flex-col gap-1 text-caption">
        {facts.map(([name, value]) => (
          <div key={`${name} ${value}`}>
            <dt className="inline text-secondary">{name}: </dt>
            <dd className="inline font-mono break-all">{value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

const COLUMNS: [DataColumn<AuditLog>, ...DataColumn<AuditLog>[]] = [
  {
    id: "time",
    header: "Time",
    cell: (entry) => <TimeDisplay at={entry.created_at} className="whitespace-nowrap" />,
  },
  {
    id: "actor",
    header: "Who",
    hideBelow: "md",
    cell: (entry) => (
      <>
        <span className="break-all">{entry.actor.label}</span>
        <span className="block text-caption text-secondary">{ACTOR_KINDS[entry.actor.type]}</span>
      </>
    ),
  },
  {
    id: "action",
    header: "What",
    cell: (entry) => (
      <>
        {AUDIT_ACTIONS[entry.action] ?? entry.action}
        <span className="block text-caption break-all text-secondary md:hidden">{entry.actor.label}</span>
        <Details entry={entry} />
      </>
    ),
  },
  { id: "target", header: "About", hideBelow: "md", cell: (entry) => <Target target={entry.target} /> },
  {
    id: "ip",
    header: "Address",
    hideBelow: "xl",
    cell: (entry) => <span className="font-mono text-code">{entry.ip}</span>,
  },
];

export function AuditLogPage() {
  const { client, permissions } = useShell();
  const params = useSearchParams();
  const filters = readFilters(params, ["action", "actor", "from", "to"]);
  const cursor = readCursor(params, "aud");
  const { action, ...rest } = toApiFilters(filters.values);
  const members = useMembers(permissions.has("members:read"));
  const keys = useApiQuery(
    ["api-keys", "all"],
    async () => (await unwrap(listApiKeys({ client, query: { limit: "100" } }))).data,
    { enabled: permissions.has("api_keys:read") },
  );
  const query = useApiQuery(
    ["audit-logs", filters.values, cursor],
    () =>
      unwrap(
        listAuditLogs({
          client,
          query: {
            ...rest,
            ...(action ? { action: [action as AuditActionName] } : {}),
            ...(cursor ? { starting_after: cursor } : {}),
          },
        }),
      ),
    { keepPrevious: true },
  );
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Audit log"
        description="Who did what, in this environment and in the organization as a whole. Entries are never changed or deleted."
      />
      <FilterBar
        filters={filters}
        fields={[
          { kind: "select", name: "action", label: "What", options: AUDIT_ACTION_OPTIONS },
          {
            kind: "select",
            name: "actor",
            label: "Who",
            options: [
              ...(members.data ?? []).map((member) => [member.user, member.email] as const),
              ...(keys.data ?? []).map((key) => [key.id, `API key: ${key.name}`] as const),
            ],
          },
          { kind: "date", name: "from", label: "From (UTC)" },
          { kind: "date", name: "to", label: "To (UTC)" },
        ]}
      />
      <ListView
        label="Audit log"
        query={query}
        columns={COLUMNS}
        empty={
          Object.keys(filters.values).length > 0
            ? { title: "No entries match", description: "Change or clear the filters to see more." }
            : {
                title: "Nothing recorded yet",
                description: "Changes to members, settings, keys and destinations appear here.",
              }
        }
      />
    </div>
  );
}
