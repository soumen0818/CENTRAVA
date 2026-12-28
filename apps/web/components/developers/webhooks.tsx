"use client";

import {
  createWebhookEndpoint,
  deleteWebhookEndpoint,
  getWebhookEndpoint,
  listWebhookDeliveries,
  listWebhookEndpoints,
  retryWebhookEndpointDeliveries,
  rotateWebhookEndpointSecret,
  testWebhookEndpoint,
  updateWebhookEndpoint,
  type WebhookDelivery,
  type WebhookEndpoint,
} from "@centrava/sdk/api";
import { STATUS_VOCABULARY } from "@centrava/ui";
import {
  Alert,
  AlertDescription,
  Button,
  ConfirmActionDialog,
  type DataColumn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  PermissionGate,
  Select,
  StatusBadge,
  TimeDisplay,
} from "@centrava/ui/react";
import { useMutation } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useState } from "react";
import { unwrap } from "../../lib/api-problem";
import { EVENT_TYPES, type EventType, isEventType } from "../../lib/developer-options";
import { readCursor, readFilters, toApiFilters } from "../../lib/list-filters";
import { FilterBar } from "../operations/filter-bar";
import { RecordLink, Section, usePath } from "../operations/movement-parts";
import { Facts, ListView, PageHeader, RecordView } from "../operations/page-parts";
import { LIVE_POLL_MS, useApiQuery, useRefresh } from "../operations/queries";
import { ProblemAlert } from "../setup/problem-alert";
import { useShell } from "../shell/shell-context";
import { CANNOT_WRITE_WEBHOOKS, DeliveryDialog, isOnItsWay, SENDING_POLL_MS, useDeliveryColumns } from "./deliveries";
import { SecretDialog } from "./secret-dialog";

function WriteGate({ children }: { children: Parameters<typeof PermissionGate>[0]["children"] }) {
  return (
    <PermissionGate allowed={useShell().permissions.has("webhooks:write")} reason={CANNOT_WRITE_WEBHOOKS}>
      {children}
    </PermissionGate>
  );
}

function useWebhooksChanged() {
  const refresh = useRefresh();
  return () => refresh("webhook-endpoints", "webhook-endpoint", "delivery-log", "deliveries", "quick-start");
}

interface EndpointInput {
  readonly url: string;
  readonly description: string | null;
  readonly event_types: EventType[];
}

function EndpointForm({
  endpoint,
  submit,
  busy,
  label,
}: {
  endpoint?: WebhookEndpoint;
  submit: (input: EndpointInput) => void;
  busy: boolean;
  label: string;
}) {
  const chosen = endpoint?.event_types ?? [];
  const [some, setSome] = useState(chosen.length > 0);
  const [invalid, setInvalid] = useState<string | null>(null);
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const types = form.getAll("event_type").map(String).filter(isEventType);
    // To the API an empty list means "every event", which is not what choosing none means here.
    if (some && types.length === 0) return setInvalid("Choose at least one event, or every event.");
    setInvalid(null);
    const description = String(form.get("description") ?? "").trim();
    submit({
      url: String(form.get("url") ?? "").trim(),
      description: description === "" ? null : description,
      event_types: some ? types : [],
    });
  };
  return (
    <form method="post" onSubmit={onSubmit} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="endpoint-url">URL</Label>
        <Input
          id="endpoint-url"
          name="url"
          className="font-mono"
          defaultValue={endpoint?.url}
          placeholder="https://your-server.example/webhooks/centrava"
          required
          maxLength={2048}
          autoComplete="off"
          spellCheck={false}
          aria-describedby="endpoint-url-hint"
        />
        <p id="endpoint-url-hint" className="text-caption text-secondary">
          A public https:// address of your own server.
        </p>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="endpoint-description">Note (optional)</Label>
        <Input
          id="endpoint-description"
          name="description"
          defaultValue={endpoint?.description ?? ""}
          maxLength={500}
          autoComplete="off"
        />
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1.5 text-label font-medium">Events to send</legend>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name="scope"
            checked={!some}
            onChange={() => setSome(false)}
            className="size-4 accent-[var(--accent)]"
          />
          Every event, including kinds added later
        </label>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name="scope"
            checked={some}
            onChange={() => setSome(true)}
            className="size-4 accent-[var(--accent)]"
          />
          Only these
        </label>
        {some ? (
          <div className="flex flex-col gap-2 pl-6">
            {Object.entries(EVENT_TYPES).map(([type, description]) => (
              <label key={type} className="flex items-start gap-2">
                <input
                  type="checkbox"
                  name="event_type"
                  value={type}
                  defaultChecked={(chosen as string[]).includes(type)}
                  className="mt-0.5 size-4 shrink-0 accent-[var(--accent)]"
                />
                <span>
                  <span className="font-mono text-code">{type}</span>
                  <span className="block text-caption text-secondary">{description}</span>
                </span>
              </label>
            ))}
          </div>
        ) : null}
      </fieldset>
      {invalid ? (
        <p role="alert" className="text-label text-danger">
          {invalid}
        </p>
      ) : null}
      <Button type="submit" className="self-end" disabled={busy}>
        {busy ? "Checking the URL…" : label}
      </Button>
    </form>
  );
}

function AddEndpoint() {
  const { client } = useShell();
  const router = useRouter();
  const path = usePath();
  const changed = useWebhooksChanged();
  const [open, setOpen] = useState(false);
  return (
    <>
      <WriteGate>
        <Button onClick={() => setOpen(true)}>Add endpoint</Button>
      </WriteGate>
      <SecretDialog
        open={open}
        onOpenChange={setOpen}
        title="Add a webhook endpoint"
        description="Centrava sends events to this address, signed so that your server can check they are real."
        secretName="Signing secret"
        action={(body: EndpointInput) => unwrap(createWebhookEndpoint({ client, body }))}
        onCreated={() => void changed()}
        onStored={(endpoint) => router.push(path(`developers/webhooks/${endpoint.id}`))}
      >
        {({ submit, busy, problem }) => (
          <div className="flex flex-col gap-4">
            {problem}
            <EndpointForm submit={submit} busy={busy} label="Add endpoint" />
          </div>
        )}
      </SecretDialog>
    </>
  );
}

const eventsOf = (endpoint: WebhookEndpoint) =>
  endpoint.event_types.length === 0 ? "Every event" : endpoint.event_types.join(", ");

export function WebhooksPage() {
  const { client } = useShell();
  const path = usePath();
  const cursor = readCursor(useSearchParams(), "we");
  const query = useApiQuery(
    ["webhook-endpoints", cursor],
    () => unwrap(listWebhookEndpoints({ client, query: cursor ? { starting_after: cursor } : {} })),
    { keepPrevious: true },
  );
  const columns: [DataColumn<WebhookEndpoint>, ...DataColumn<WebhookEndpoint>[]] = [
    {
      id: "url",
      header: "URL",
      cell: (endpoint) => (
        <>
          <RecordLink href={path(`developers/webhooks/${endpoint.id}`)}>
            <span className="font-mono text-code break-all">{endpoint.url}</span>
          </RecordLink>
          {endpoint.description ? (
            <span className="block text-caption text-secondary">{endpoint.description}</span>
          ) : null}
        </>
      ),
    },
    { id: "status", header: "Status", cell: (e) => <StatusBadge kind="webhookEndpoint" status={e.status} /> },
    {
      id: "events",
      header: "Events",
      hideBelow: "md",
      cell: ({ event_types }) =>
        event_types.length === 0
          ? "Every event"
          : `${event_types.length} ${event_types.length === 1 ? "kind" : "kinds"}`,
    },
    { id: "created", header: "Added", hideBelow: "lg", cell: (e) => <TimeDisplay at={e.created_at} /> },
  ];
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Webhooks"
        description="Messages Centrava sends to your server when something happens, such as a credited deposit."
        actions={<AddEndpoint />}
      />
      <ListView
        label="Webhook endpoints"
        query={query}
        columns={columns}
        empty={{
          title: "No endpoints yet",
          description: "Add your server's address, and it hears about every deposit within seconds.",
        }}
      />
    </div>
  );
}

/** The button, and what came of it: they sit in different places on the page. */
function useSendTest(endpoint: WebhookEndpoint) {
  const { client } = useShell();
  const changed = useWebhooksChanged();
  const test = useMutation({
    mutationFn: () => unwrap(testWebhookEndpoint({ client, path: { id: endpoint.id } })),
    onSuccess: () => changed(),
  });
  return {
    button: (
      <WriteGate>
        <Button size="sm" disabled={test.isPending} onClick={() => test.mutate()}>
          {test.isPending ? "Sending…" : "Send test event"}
        </Button>
      </WriteGate>
    ),
    result: test.isSuccess ? (
      <p role="status" className="text-secondary">
        Test event sent. Its result appears in the delivery log below.
      </p>
    ) : (
      <ProblemAlert error={test.error} />
    ),
  };
}

function EditEndpoint({ endpoint }: { endpoint: WebhookEndpoint }) {
  const { client } = useShell();
  const changed = useWebhooksChanged();
  const [open, setOpen] = useState(false);
  const save = useMutation({
    mutationFn: (body: EndpointInput) => unwrap(updateWebhookEndpoint({ client, path: { id: endpoint.id }, body })),
    onSuccess: async () => {
      await changed();
      setOpen(false);
    },
  });
  const change = (next: boolean) => {
    if (next) save.reset();
    setOpen(next);
  };
  return (
    <>
      <WriteGate>
        <Button variant="secondary" size="sm" onClick={() => change(true)}>
          Edit
        </Button>
      </WriteGate>
      <Dialog open={open} onOpenChange={change}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit the endpoint</DialogTitle>
            <DialogDescription>The signing secret stays the same.</DialogDescription>
          </DialogHeader>
          <ProblemAlert error={save.error} />
          <EndpointForm endpoint={endpoint} submit={(input) => save.mutate(input)} busy={save.isPending} label="Save" />
        </DialogContent>
      </Dialog>
    </>
  );
}

function RotateSecret({ endpoint }: { endpoint: WebhookEndpoint }) {
  const { client } = useShell();
  const changed = useWebhooksChanged();
  const [open, setOpen] = useState(false);
  return (
    <>
      <WriteGate>
        <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
          Rotate secret
        </Button>
      </WriteGate>
      <SecretDialog
        open={open}
        onOpenChange={setOpen}
        title="Rotate the signing secret"
        description="Makes a new secret. While both are valid, every message carries both signatures, so you can switch without missing one."
        secretName="Signing secret"
        action={(overlap: number) =>
          unwrap(rotateWebhookEndpointSecret({ client, path: { id: endpoint.id }, body: { overlap_hours: overlap } }))
        }
        onCreated={() => void changed()}
      >
        {({ submit, busy, problem }) => (
          <form
            method="post"
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              submit(Number(new FormData(event.currentTarget).get("overlap")));
            }}
          >
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="overlap">The old secret stops working</Label>
              <Select id="overlap" name="overlap" defaultValue="24">
                <option value="24">In 24 hours</option>
                <option value="1">In 1 hour</option>
                <option value="0">Now (it leaked)</option>
              </Select>
            </div>
            {problem}
            <Button type="submit" className="self-end" disabled={busy}>
              {busy ? "Rotating…" : "Make a new secret"}
            </Button>
          </form>
        )}
      </SecretDialog>
    </>
  );
}

function PauseOrEnable({ endpoint }: { endpoint: WebhookEndpoint }) {
  const { client, environment } = useShell();
  const changed = useWebhooksChanged();
  const [open, setOpen] = useState(false);
  const pausing = endpoint.status === "enabled";
  return (
    <>
      <WriteGate>
        <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
          {pausing ? "Pause" : "Enable"}
        </Button>
      </WriteGate>
      <ConfirmActionDialog
        open={open}
        onOpenChange={setOpen}
        environment={environment}
        title={pausing ? "Pause this endpoint?" : "Enable this endpoint?"}
        description={
          pausing
            ? "Your server hears nothing until you enable it again. Events that happen meanwhile are not sent to it later, but stay in the event log."
            : "Events are sent to it again from now on. Deliveries that were already waiting are sent too."
        }
        confirmLabel={pausing ? "Pause endpoint" : "Enable endpoint"}
        tone={pausing ? "danger" : "primary"}
        onConfirm={async () => {
          const status = pausing ? "disabled" : "enabled";
          await unwrap(updateWebhookEndpoint({ client, path: { id: endpoint.id }, body: { status } }));
          await changed();
        }}
      />
    </>
  );
}

function DeleteEndpoint({ endpoint }: { endpoint: WebhookEndpoint }) {
  const { client, environment } = useShell();
  const changed = useWebhooksChanged();
  const [open, setOpen] = useState(false);
  return (
    <>
      <WriteGate>
        <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
          Delete
        </Button>
      </WriteGate>
      <ConfirmActionDialog
        open={open}
        onOpenChange={setOpen}
        environment={environment}
        title="Delete this webhook endpoint?"
        description={
          <>
            <span className="font-mono break-all">{endpoint.url}</span> receives nothing more. This cannot be undone.
            Its delivery log is kept.
          </>
        }
        confirmLabel="Delete endpoint"
        confirmationText="delete"
        onConfirm={async () => {
          await unwrap(deleteWebhookEndpoint({ client, path: { id: endpoint.id } }));
          await changed();
        }}
      />
    </>
  );
}

function RetryFailed({ endpoint }: { endpoint: WebhookEndpoint }) {
  const { client } = useShell();
  const changed = useWebhooksChanged();
  const [open, setOpen] = useState(false);
  const retry = useMutation({
    mutationFn: (days: number) =>
      unwrap(
        retryWebhookEndpointDeliveries({
          client,
          path: { id: endpoint.id },
          body: { created: { gte: new Date(Date.now() - days * 86_400_000).toISOString() } },
        }),
      ),
    onSuccess: () => changed(),
  });
  const change = (next: boolean) => {
    if (next) retry.reset();
    setOpen(next);
  };
  return (
    <>
      <WriteGate>
        <Button variant="secondary" size="sm" onClick={() => change(true)}>
          Retry failed…
        </Button>
      </WriteGate>
      <Dialog open={open} onOpenChange={change}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Retry failed deliveries</DialogTitle>
            <DialogDescription>
              After your server is fixed: sends every delivery that failed for good once more, oldest first.
            </DialogDescription>
          </DialogHeader>
          <form
            method="post"
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              retry.mutate(Number(new FormData(event.currentTarget).get("days")));
            }}
          >
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="retry-days">Created in the last</Label>
              <Select id="retry-days" name="days" defaultValue="1">
                <option value="1">24 hours</option>
                <option value="7">7 days</option>
                <option value="30">30 days</option>
              </Select>
            </div>
            {retry.data ? (
              <p role="status">
                {retry.data.retried === 0
                  ? "Nothing to retry in this period."
                  : `${retry.data.retried.toLocaleString("en")} queued.`}
                {retry.data.has_more ? " There are more: press the button again." : ""}
              </p>
            ) : null}
            <ProblemAlert error={retry.error} />
            <Button type="submit" className="self-end" disabled={retry.isPending}>
              {retry.isPending ? "Queueing…" : "Retry them"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** `reconciliation.completed` may break after the dot, so that a phone still shows the status next to it. */
function EventName({ type }: { type: string }) {
  const [object, action] = type.split(".");
  return (
    <span className="font-mono text-code">
      {object}.<wbr />
      {action}
    </span>
  );
}

const EVENT_COLUMN: DataColumn<WebhookDelivery> = {
  id: "event",
  header: "Event",
  cell: (d) => (d.event_type === "webhook.ping" ? "Test event" : <EventName type={d.event_type} />),
};

function DeliveryLog({ endpoint }: { endpoint: WebhookEndpoint }) {
  const { client } = useShell();
  const params = useSearchParams();
  const filters = readFilters(params, ["delivery_status", "from", "to"]);
  const cursor = readCursor(params, "wd");
  const { status, ...rest } = toApiFilters(filters.values);
  const query = useApiQuery(
    ["delivery-log", endpoint.id, filters.values, cursor],
    () =>
      unwrap(
        listWebhookDeliveries({
          client,
          query: {
            endpoint: endpoint.id,
            ...rest,
            ...(status ? { status: [status as WebhookDelivery["status"]] } : {}),
            ...(cursor ? { starting_after: cursor } : {}),
          },
        }),
      ),
    {
      keepPrevious: true,
      refetchInterval: (current) => (current.state.data?.data.some(isOnItsWay) ? SENDING_POLL_MS : LIVE_POLL_MS),
    },
  );
  const filtered = Object.keys(filters.values).length > 0;
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-section">Delivery log</h2>
        {endpoint.status === "enabled" ? <RetryFailed endpoint={endpoint} /> : null}
      </div>
      <FilterBar
        filters={filters}
        fields={[
          {
            kind: "select",
            name: "delivery_status",
            label: "Status",
            options: Object.entries(STATUS_VOCABULARY.webhookDelivery).map(([value, { label }]) => [value, label]),
          },
          { kind: "date", name: "from", label: "From (UTC)" },
          { kind: "date", name: "to", label: "To (UTC)" },
        ]}
      />
      <ListView
        label="Deliveries"
        query={query}
        columns={useDeliveryColumns(EVENT_COLUMN)}
        empty={
          filtered
            ? { title: "No deliveries match", description: "Change or clear the filters to see more." }
            : { title: "Nothing sent yet", description: "Send a test event to check that your server receives it." }
        }
      />
      <DeliveryDialog />
    </section>
  );
}

function EndpointRecord({ endpoint }: { endpoint: WebhookEndpoint }) {
  const test = useSendTest(endpoint);
  const live = endpoint.status !== "archived";
  const overlap = endpoint.previous_secret_expires_at;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3">
            Webhook endpoint
            <StatusBadge kind="webhookEndpoint" status={endpoint.status} />
          </span>
        }
        description={<span className="font-mono text-code break-all">{endpoint.url}</span>}
        actions={
          live ? (
            <>
              {endpoint.status === "enabled" ? test.button : null}
              <EditEndpoint endpoint={endpoint} />
              <RotateSecret endpoint={endpoint} />
              <PauseOrEnable endpoint={endpoint} />
              <DeleteEndpoint endpoint={endpoint} />
            </>
          ) : null
        }
      />
      {test.result}
      {endpoint.status === "auto_disabled" ? (
        <Alert tone="danger">
          <AlertDescription className="text-primary">
            {STATUS_VOCABULARY.webhookEndpoint.auto_disabled.description}
          </AlertDescription>
        </Alert>
      ) : null}
      <Section title="Details">
        <Facts
          items={[
            [
              "ID",
              <span key="i" className="font-mono text-code break-all">
                {endpoint.id}
              </span>,
            ],
            ...(endpoint.description ? [["Note", endpoint.description] as const] : []),
            ["Events", eventsOf(endpoint)],
            [
              "Signing secret",
              overlap && new Date(overlap) > new Date() ? (
                <span key="s">
                  The new one is in use. The old one also works until <TimeDisplay at={overlap} format="full" />
                </span>
              ) : (
                "In use. It was shown once; rotate it to get a new one."
              ),
            ],
            ["Added", <TimeDisplay key="t" at={endpoint.created_at} format="full" />],
          ]}
        />
      </Section>
      <DeliveryLog endpoint={endpoint} />
    </div>
  );
}

export function WebhookPage({ id }: { id: string }) {
  const { client } = useShell();
  const query = useApiQuery(["webhook-endpoint", id], () => unwrap(getWebhookEndpoint({ client, path: { id } })));
  return (
    <RecordView query={query} noun="webhook endpoint">
      {(endpoint) => <EndpointRecord endpoint={endpoint} />}
    </RecordView>
  );
}
