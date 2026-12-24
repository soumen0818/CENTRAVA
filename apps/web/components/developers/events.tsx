"use client";

import {
  type Event,
  getEvent,
  listEvents,
  listWebhookDeliveries,
  listWebhookEndpoints,
  type WebhookDelivery,
} from "@centrava/sdk/api";
import { CodeSnippet, type DataColumn, DataTable, Skeleton, TimeDisplay } from "@centrava/ui/react";
import { useSearchParams } from "next/navigation";
import { unwrap } from "../../lib/api-problem";
import { recordPath } from "../../lib/command-jump";
import { EVENT_TYPES, type EventType } from "../../lib/developer-options";
import { readCursor, readFilters, toApiFilters } from "../../lib/list-filters";
import { FilterBar } from "../operations/filter-bar";
import { CopyJson, RecordLink, Section, usePath } from "../operations/movement-parts";
import { Facts, ListView, PageHeader, QueryError, RecordView, StaleData } from "../operations/page-parts";
import { LIVE_POLL_MS, useApiQuery } from "../operations/queries";
import { useShell } from "../shell/shell-context";
import { DeliveryDialog, isOnItsWay, SENDING_POLL_MS, useDeliveryColumns } from "./deliveries";

/** The record an event is about, linked to its page when it has one. */
function Subject({ event }: { event: Event }) {
  const path = usePath();
  const id = event.data.object["id"];
  if (typeof id !== "string") return "Unknown";
  const page = recordPath(id);
  const text = <span className="font-mono text-code break-all">{id}</span>;
  return page === null ? text : <RecordLink href={path(page)}>{text}</RecordLink>;
}

export function EventsPage() {
  const { client } = useShell();
  const path = usePath();
  const params = useSearchParams();
  const filters = readFilters(params, ["type", "from", "to"]);
  const cursor = readCursor(params, "evt");
  const { type, ...rest } = toApiFilters(filters.values);
  const query = useApiQuery(
    ["events", filters.values, cursor],
    () =>
      unwrap(
        listEvents({
          client,
          query: {
            ...rest,
            ...(type ? { type: [type as EventType] } : {}),
            ...(cursor ? { starting_after: cursor } : {}),
          },
        }),
      ),
    { keepPrevious: true, refetchInterval: cursor ? false : LIVE_POLL_MS },
  );
  const columns: [DataColumn<Event>, ...DataColumn<Event>[]] = [
    {
      id: "created",
      header: "Happened",
      cell: (event) => (
        <RecordLink href={path(`developers/events/${event.id}`)}>
          <span className="sr-only">Event, </span>
          <TimeDisplay at={event.created_at} className="whitespace-nowrap" />
        </RecordLink>
      ),
    },
    { id: "type", header: "Type", cell: (event) => <span className="font-mono text-code">{event.type}</span> },
    { id: "meaning", header: "Meaning", hideBelow: "lg", cell: (event) => EVENT_TYPES[event.type] },
    { id: "subject", header: "About", hideBelow: "md", cell: (event) => <Subject event={event} /> },
  ];
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Event log"
        description="Everything that happened, exactly as webhooks report it. Events are never changed or deleted."
      />
      <StaleData />
      <FilterBar
        filters={filters}
        fields={[
          {
            kind: "select",
            name: "type",
            label: "Type",
            options: Object.keys(EVENT_TYPES).map((value) => [value, value]),
          },
          { kind: "date", name: "from", label: "From (UTC)" },
          { kind: "date", name: "to", label: "To (UTC)" },
        ]}
      />
      <ListView
        label="Events"
        query={query}
        columns={columns}
        empty={
          Object.keys(filters.values).length > 0
            ? { title: "No events match", description: "Change or clear the filters to see more." }
            : { title: "No events yet", description: "The first deposit to one of your destinations appears here." }
        }
      />
    </div>
  );
}

function EventDeliveries({ event }: { event: Event }) {
  const { client, permissions } = useShell();
  const path = usePath();
  const allowed = permissions.has("webhooks:read");
  const query = useApiQuery(
    ["deliveries", { event: event.id }],
    async () => (await unwrap(listWebhookDeliveries({ client, query: { event: event.id, limit: "100" } }))).data,
    {
      enabled: allowed,
      refetchInterval: (current) => (current.state.data?.some(isOnItsWay) ? SENDING_POLL_MS : LIVE_POLL_MS),
    },
  );
  const endpoints = useApiQuery(
    ["webhook-endpoints", "all"],
    async () => (await unwrap(listWebhookEndpoints({ client, query: { limit: "100" } }))).data,
    { enabled: allowed },
  );
  const urls = new Map(endpoints.data?.map((endpoint) => [endpoint.id, endpoint.url]));
  const columns = useDeliveryColumns({
    id: "endpoint",
    header: "Endpoint",
    cell: (d: WebhookDelivery) => (
      <RecordLink href={path(`developers/webhooks/${d.endpoint}`)}>
        <span className="font-mono text-code break-all">{urls.get(d.endpoint) ?? d.endpoint}</span>
      </RecordLink>
    ),
  });
  if (!allowed) {
    return <p className="text-secondary">Only owners, admins and developers can see webhook deliveries.</p>;
  }
  if (query.isPending) return <Skeleton className="h-10 w-full" />;
  if (query.data === undefined) return <QueryError error={query.error as Error} onRetry={() => void query.refetch()} />;
  if (query.data.length === 0) {
    return <p className="text-secondary">Not sent: no webhook endpoint listened for this event when it happened.</p>;
  }
  return (
    <>
      <DataTable label="Webhook deliveries" columns={columns} rows={query.data} rowKey={(d) => d.id} />
      <DeliveryDialog />
    </>
  );
}

function EventRecord({ event }: { event: Event }) {
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={<span className="font-mono break-all">{event.type}</span>}
        description={EVENT_TYPES[event.type]}
        actions={<CopyJson value={event} />}
      />
      <Section title="Details">
        <Facts
          items={[
            [
              "ID",
              <span key="i" className="font-mono text-code break-all">
                {event.id}
              </span>,
            ],
            ["About", <Subject key="s" event={event} />],
            ["Happened", <TimeDisplay key="t" at={event.created_at} format="full" />],
          ]}
        />
      </Section>
      <Section title="Webhook deliveries">
        <EventDeliveries event={event} />
      </Section>
      <Section title="What is sent">
        <p className="text-secondary">
          The record as it was when this happened. It may have changed since, so fetch it again before acting on it.
        </p>
        <CodeSnippet
          title="Event as JSON"
          samples={[{ id: "json", label: "JSON", code: JSON.stringify(event, null, 2) }]}
        />
      </Section>
    </div>
  );
}

export function EventPage({ id }: { id: string }) {
  const { client } = useShell();
  const query = useApiQuery(["event", id], () => unwrap(getEvent({ client, path: { id } })));
  return (
    <RecordView query={query} noun="event">
      {(event) => <EventRecord event={event} />}
    </RecordView>
  );
}
