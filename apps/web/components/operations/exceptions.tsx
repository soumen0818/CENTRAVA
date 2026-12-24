"use client";

import {
  type Exception,
  type ExceptionTrailEntry,
  getException,
  listExceptions,
  updateException,
} from "@centrava/sdk/api";
import { STATUS_VOCABULARY } from "@centrava/ui";
import {
  AddressDisplay,
  AmountDisplay,
  Button,
  CodeSnippet,
  type DataColumn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  EventTimeline,
  HashDisplay,
  Label,
  PermissionGate,
  StatusBadge,
  Textarea,
  TimeDisplay,
} from "@centrava/ui/react";
import { useMutation } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { type FormEvent, type ReactNode, useState } from "react";
import { unwrap } from "../../lib/api-problem";
import { recordPath } from "../../lib/command-jump";
import { EXCEPTION_TYPES, type ExceptionTypeName } from "../../lib/exception-types";
import { dayRange, readCursor, readFilters } from "../../lib/list-filters";
import { ProblemAlert } from "../setup/problem-alert";
import { useShell } from "../shell/shell-context";
import { Actor } from "./actor";
import { UNMATCHED } from "./deposits";
import { FilterBar, type FilterField } from "./filter-bar";
import { CopyJson, DestinationLink, RecordLink, Section, usePath } from "./movement-parts";
import { Facts, ListView, PageHeader, RecordView, StaleData } from "./page-parts";
import { LIVE_POLL_MS, useApiQuery, useAssets, useRefresh } from "./queries";

type Status = Exception["status"];
const NEEDS_WORK: Status[] = ["open", "investigating"];
const isClosed = (status: Status) => status === "resolved" || status === "dismissed";

const FIELDS: readonly FilterField[] = [
  {
    kind: "select",
    name: "exception_status",
    label: "Status",
    none: "Open and investigating",
    options: [
      ...Object.entries(STATUS_VOCABULARY.exception).map(
        ([value, { label }]) => [value, `Only ${label.toLowerCase()}`] as const,
      ),
      ["any", "All"],
    ],
  },
  {
    kind: "select",
    name: "severity",
    label: "Severity",
    options: (["critical", "warning", "info"] as const).map((value) => [
      value,
      STATUS_VOCABULARY.severity[value].label,
    ]),
  },
  {
    kind: "select",
    name: "exception_type",
    label: "Type",
    options: Object.entries(EXCEPTION_TYPES).map(([value, { label }]) => [value, label] as const),
  },
  { kind: "date", name: "from", label: "From (UTC)" },
  { kind: "date", name: "to", label: "To (UTC)" },
];

export function ExceptionsPage() {
  const { client } = useShell();
  const path = usePath();
  const params = useSearchParams();
  const filters = readFilters(params, ["exception_status", "severity", "exception_type", "from", "to"]);
  const cursor = readCursor(params, "exc");
  const { exception_status: status, severity, exception_type: type } = filters.values;
  const { start, end } = dayRange(filters.values);
  const query = useApiQuery(
    ["exceptions", "list", filters.values, cursor],
    () =>
      unwrap(
        listExceptions({
          client,
          query: {
            // Closed ones are history: without a choice, the page is the list of what needs someone.
            ...(status === "any" ? {} : { status: status === undefined ? NEEDS_WORK : [status as Status] }),
            ...(severity ? { severity: severity as Exception["severity"] } : {}),
            ...(type ? { type: type as ExceptionTypeName } : {}),
            ...(start ? { "opened[gte]": start } : {}),
            ...(end ? { "opened[lt]": end } : {}),
            ...(cursor ? { starting_after: cursor } : {}),
          },
        }),
      ),
    { keepPrevious: true, refetchInterval: cursor ? false : LIVE_POLL_MS },
  );
  const columns: [DataColumn<Exception>, ...DataColumn<Exception>[]] = [
    {
      id: "title",
      header: "What",
      cell: (exception) => (
        <>
          <RecordLink href={path(`exceptions/${exception.id}`)}>{exception.title}</RecordLink>
          <span className="block text-caption text-secondary">
            {EXCEPTION_TYPES[exception.type].label}
            <span className="md:hidden">
              , <TimeDisplay at={exception.opened_at} />
            </span>
          </span>
        </>
      ),
    },
    { id: "severity", header: "Severity", cell: (e) => <StatusBadge kind="severity" status={e.severity} /> },
    {
      id: "status",
      header: "Status",
      hideBelow: "md",
      cell: (e) => <StatusBadge kind="exception" status={e.status} />,
    },
    {
      id: "opened",
      header: "Opened",
      hideBelow: "md",
      cell: (e) => <TimeDisplay at={e.opened_at} className="whitespace-nowrap" />,
    },
  ];
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Exceptions"
        description="Things Centrava could not settle by itself and that need a person, newest first."
      />
      <StaleData />
      <FilterBar fields={FIELDS} filters={filters} />
      <ListView
        label="Exceptions"
        query={query}
        columns={columns}
        empty={
          Object.keys(filters.values).length > 0
            ? { title: "No exceptions match", description: "Change or clear the filters to see more." }
            : {
                title: "Nothing needs attention",
                description:
                  "Unmatched deposits, discrepancies and other problems appear here until someone closes them.",
              }
        }
      />
    </div>
  );
}

/**
 * Details are evidence with keys that depend on the type. These have a label of their own, and come
 * first, in this order; unknown ones follow, by their name.
 */
const DETAIL_LABELS: Record<string, string> = {
  count: "Reports collected",
  reason: "Reason",
  amount: "Amount",
  symbol: "Asset",
  onchainBalance: "On the network",
  ledgerBalance: "In the ledger",
  difference: "Difference (network minus ledger)",
  imbalance: "Unaccounted for",
  deposit: "Deposit",
  outflow: "Outflow",
  destination: "Destination",
  destinations: "Destinations",
  check: "Check",
  run: "Reconciliation run",
  ledger: "Ledger",
  recordedFromLedger: "Recorded since ledger",
  lastLedgerRead: "Last ledger read",
  transactionHash: "Transaction",
  asset: "Token contract",
  contractId: "Token contract",
};
const CHECKS: Record<string, string> = {
  chain_balance: "Network balance against the ledger",
  accounting_identity: "The ledger's accounts add up",
};
const AMOUNTS = new Set(["amount", "onchainBalance", "ledgerBalance", "difference", "imbalance"]);
const LEDGERS = new Set(["ledger", "recordedFromLedger", "lastLedgerRead"]);
const ORDER = Object.keys(DETAIL_LABELS);
const HIDDEN = new Set(["collective", "latest"]);

function detailLabel(key: string): string {
  if (Object.hasOwn(DETAIL_LABELS, key)) return DETAIL_LABELS[key] as string;
  const words = key
    .replaceAll("_", " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function DetailValue({ name, value, contract }: { name: string; value: unknown; contract: unknown }) {
  const path = usePath();
  const asset = useAssets().find(({ contract_id }) => contract_id === contract);
  if (Array.isArray(value)) {
    return (
      <ul className="flex flex-col gap-1">
        {value.map((entry) => (
          <li key={String(entry)}>
            <DetailValue name={name} value={entry} contract={contract} />
          </li>
        ))}
      </ul>
    );
  }
  if (value !== null && typeof value === "object") {
    return (
      <CodeSnippet
        title={detailLabel(name)}
        samples={[{ id: "json", label: "JSON", code: JSON.stringify(value, null, 2) }]}
      />
    );
  }
  if (value === null) return "None";
  const text = String(value);
  if (AMOUNTS.has(name) && /^-?\d+$/.test(text)) {
    // Without a known asset, the decimals are unknown too: guessing them would show a wrong amount.
    return asset ? <AmountDisplay raw={text} decimals={asset.decimals} asset={asset.symbol} /> : `${text} raw units`;
  }
  if (LEDGERS.has(name) && typeof value === "number") return value.toLocaleString("en");
  if (name === "reason" && Object.hasOwn(UNMATCHED, text)) return UNMATCHED[text as keyof typeof UNMATCHED];
  if (name === "check" && Object.hasOwn(CHECKS, text)) return CHECKS[text];
  if (/^[0-9a-f]{64}$/.test(text)) return <HashDisplay hash={text} />;
  if (/^[CG][A-Z2-7]{55}$/.test(text)) return <AddressDisplay address={text} />;
  if (/^dst_[0-9a-z]{26}$/.test(text)) return <DestinationLink id={text} />;
  if (/^[a-z]{2,4}_[0-9a-z]{26}$/.test(text)) {
    const page = recordPath(text);
    const id = <span className="font-mono text-code break-all">{text}</span>;
    return page === null ? id : <RecordLink href={path(page)}>{id}</RecordLink>;
  }
  return typeof value === "string" && /^[a-z]+(_[a-z]+)+$/.test(text) ? text.replaceAll("_", " ") : text;
}

/** `about` is the record the exception is about: already shown, so not repeated. */
function Details({ details, about }: { details: Record<string, unknown>; about?: string | undefined }) {
  const rank = (name: string) => (ORDER.includes(name) ? ORDER.indexOf(name) : ORDER.length);
  const contract = details["asset"] ?? details["contractId"];
  return (
    <Facts
      items={Object.entries(details)
        .filter(([name, value]) => !HIDDEN.has(name) && value !== about)
        .sort(([a], [b]) => rank(a) - rank(b))
        .map(([name, value]) => [
          detailLabel(name),
          <DetailValue key={name} name={name} value={value} contract={contract} />,
        ])}
    />
  );
}

/** Many reports in one exception: how many, the newest one, and the deposits behind them. */
function Collected({ exception }: { exception: Exception }) {
  const path = usePath();
  const { latest } = exception.details;
  return (
    <Section title="Collected reports">
      <p className="text-secondary">
        There were so many of these at once that this exception stands for all later ones. It keeps collecting until
        someone closes it.
      </p>
      {exception.type === "unmatched_deposit" ? (
        <p>
          <RecordLink href={path(`deposits?exception=${exception.id}`)}>See every deposit it collected</RecordLink>
        </p>
      ) : null}
      {latest !== null && typeof latest === "object" ? (
        <>
          <h3 className="text-label text-secondary">The newest one</h3>
          <Details details={latest as Record<string, unknown>} />
        </>
      ) : null}
    </Section>
  );
}

function trailTitle({ action, status }: ExceptionTrailEntry): string {
  if (action === "opened") return "Opened";
  if (action === "linked") return "Linked to a record";
  if (action === "commented" || status === null) return "Note";
  return status === "open" ? "Put back to open" : STATUS_VOCABULARY.exception[status].label;
}

function Trail({ trail }: { trail: readonly ExceptionTrailEntry[] }) {
  return (
    <EventTimeline
      label="Exception history"
      steps={trail.map((entry, index) => ({
        id: String(index),
        title: trailTitle(entry),
        state: "done",
        at: entry.created_at,
        detail: (
          <>
            <span className="block">
              By <Actor actor={entry.actor} />
            </span>
            {entry.note ? (
              <span className="block break-words whitespace-pre-wrap text-primary">{entry.note}</span>
            ) : null}
          </>
        ),
      }))}
    />
  );
}

type NoteAction = "note" | "resolved" | "dismissed";
const NOTE_DIALOGS: Record<NoteAction, { button: string; title: string; description: string; label: string }> = {
  note: {
    button: "Add note",
    title: "Add a note",
    description: "Everyone in your organization can read it. Notes are never changed or deleted.",
    label: "Note",
  },
  resolved: {
    button: "Resolve",
    title: "Resolve this exception?",
    description: "The problem was real and is fixed. This is final: if it happens again, a new exception opens.",
    label: "What was wrong, and how was it fixed?",
  },
  dismissed: {
    button: "Dismiss",
    title: "Dismiss this exception?",
    description: "Nothing had to be done. This is final: if it happens again, a new exception opens.",
    label: "Why does it need no action?",
  },
};

function useUpdate(id: string) {
  const { client } = useShell();
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (body: { status?: Status; note?: string }) => unwrap(updateException({ client, path: { id }, body })),
    // Also after a refusal: usually a colleague closed it meanwhile, and the page should show that.
    onSettled: () => refresh("exception", "exceptions", "open-exceptions"),
  });
}

const CANNOT_WRITE = "Your role cannot work on exceptions. Ask an owner, admin or operator.";

function WriteGate({ children }: { children: Parameters<typeof PermissionGate>[0]["children"] }) {
  return (
    <PermissionGate allowed={useShell().permissions.has("exceptions:write")} reason={CANNOT_WRITE}>
      {children}
    </PermissionGate>
  );
}

function WithNote({ id, action, primary = false }: { id: string; action: NoteAction; primary?: boolean }) {
  const [open, setOpen] = useState(false);
  const update = useUpdate(id);
  const text = NOTE_DIALOGS[action];
  const change = (next: boolean) => {
    if (update.isPending) return;
    update.reset();
    setOpen(next);
  };
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const note = String(new FormData(event.currentTarget).get("note") ?? "").trim();
    if (note === "") return;
    update.mutate({ note, ...(action === "note" ? {} : { status: action }) }, { onSuccess: () => setOpen(false) });
  };
  return (
    <>
      <WriteGate>
        <Button variant={primary ? "primary" : "secondary"} size="sm" onClick={() => change(true)}>
          {text.button}
        </Button>
      </WriteGate>
      <Dialog open={open} onOpenChange={change}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{text.title}</DialogTitle>
            <DialogDescription>{text.description}</DialogDescription>
          </DialogHeader>
          <form method="post" onSubmit={onSubmit} className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="exception-note">{text.label}</Label>
              <Textarea
                id="exception-note"
                name="note"
                required
                maxLength={2000}
                aria-describedby="exception-note-hint"
              />
              <p id="exception-note-hint" className="text-caption text-secondary">
                No passwords, keys or personal data.
              </p>
            </div>
            <ProblemAlert error={update.error} />
            <Button type="submit" className="self-end" disabled={update.isPending}>
              {update.isPending ? "Saving…" : action === "note" ? "Save note" : `${text.button} exception`}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** What can be done now, by status. A closed exception still takes notes. */
function Actions({ exception }: { exception: Exception }) {
  const update = useUpdate(exception.id);
  const move = (status: Status, label: string): ReactNode => (
    <WriteGate>
      <Button variant="secondary" size="sm" disabled={update.isPending} onClick={() => update.mutate({ status })}>
        {label}
      </Button>
    </WriteGate>
  );
  return (
    <>
      {isClosed(exception.status) ? null : (
        <>
          {exception.status === "open"
            ? move("investigating", "Start investigating")
            : move("open", "Put back to open")}
          <WithNote id={exception.id} action="dismissed" />
          <WithNote id={exception.id} action="resolved" primary />
        </>
      )}
      <WithNote id={exception.id} action="note" />
      {update.error ? (
        <div className="basis-full">
          <ProblemAlert error={update.error} />
        </div>
      ) : null}
    </>
  );
}

function ExceptionRecord({ exception }: { exception: Exception }) {
  const text = EXCEPTION_TYPES[exception.type];
  const { subject } = exception;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={<span className="break-words">{exception.title}</span>}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge kind="severity" status={exception.severity} />
            <StatusBadge kind="exception" status={exception.status} />
            <span className="font-mono text-code break-all">{exception.id}</span>
          </span>
        }
        actions={<CopyJson value={exception} />}
      />
      <StaleData />
      <div className="flex flex-wrap items-center gap-2">
        <Actions exception={exception} />
      </div>
      <Section title={text.label}>
        <p>{text.meaning}</p>
        {isClosed(exception.status) ? null : (
          <p>
            <strong>What to do: </strong>
            {text.next}
          </p>
        )}
      </Section>
      <Section title="Details">
        <Facts
          items={[
            ...(subject
              ? [["About", <DetailValue key="a" name="subject" value={subject.id} contract={null} />] as const]
              : []),
            ["Opened", <TimeDisplay key="o" at={exception.opened_at} format="full" />],
            ...(exception.resolved_at
              ? [["Closed", <TimeDisplay key="c" at={exception.resolved_at} format="full" />] as const]
              : []),
          ]}
        />
        <Details details={exception.details} about={subject?.id} />
      </Section>
      {exception.details["collective"] === true ? <Collected exception={exception} /> : null}
      <Section title="History">
        <Trail trail={exception.trail ?? []} />
      </Section>
    </div>
  );
}

export function ExceptionPage({ id }: { id: string }) {
  const { client } = useShell();
  const query = useApiQuery(
    ["exception", id],
    () => unwrap(getException({ client, path: { id }, query: { "expand[]": ["trail"] } })),
    { refetchInterval: LIVE_POLL_MS },
  );
  return (
    <RecordView query={query} noun="exception">
      {(exception) => <ExceptionRecord exception={exception} />}
    </RecordView>
  );
}
