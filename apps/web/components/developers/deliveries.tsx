"use client";

import {
  getWebhookDelivery,
  retryWebhookDelivery,
  type WebhookDelivery,
  type WebhookDeliveryWithAttempts,
} from "@centrava/sdk/api";
import {
  Button,
  type DataColumn,
  DataTableSkeleton,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  PermissionGate,
  StatusBadge,
  TimeDisplay,
} from "@centrava/ui/react";
import { useMutation } from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { unwrap } from "../../lib/api-problem";
import { attemptResult } from "../../lib/developer-options";
import { isPublicId } from "../../lib/list-filters";
import { RecordLink, usePath } from "../operations/movement-parts";
import { Facts, QueryError } from "../operations/page-parts";
import { useApiQuery, useRefresh } from "../operations/queries";
import { ProblemAlert } from "../setup/problem-alert";
import { useShell } from "../shell/shell-context";

export const CANNOT_WRITE_WEBHOOKS = "Your role cannot manage webhooks. Ask an owner, admin or developer.";

/** How often a page asks while something is on its way: the worker sends within about a second. */
export const SENDING_POLL_MS = 2_000;

export const isOnItsWay = (delivery: Pick<WebhookDelivery, "status">) => delivery.status === "pending";

/** The page's URL with this delivery open; the other parameters stay. */
function useDeliveryHref() {
  const pathname = usePathname();
  const params = useSearchParams();
  return (id: string | null) => {
    const search = new URLSearchParams(params);
    if (id === null) search.delete("delivery");
    else search.set("delivery", id);
    const text = search.toString();
    return text === "" ? pathname : `${pathname}?${text}`;
  };
}

/** Columns of a delivery log. `about` is what the page is not already about. */
export function useDeliveryColumns(
  about: DataColumn<WebhookDelivery>,
): [DataColumn<WebhookDelivery>, ...DataColumn<WebhookDelivery>[]] {
  const href = useDeliveryHref();
  return [
    {
      id: "created",
      header: "Created",
      cell: (d) => (
        <RecordLink href={href(d.id)}>
          <span className="sr-only">Delivery, </span>
          <TimeDisplay at={d.created_at} className="whitespace-nowrap" />
        </RecordLink>
      ),
    },
    about,
    { id: "status", header: "Status", cell: (d) => <StatusBadge kind="webhookDelivery" status={d.status} /> },
    { id: "attempts", header: "Attempts", align: "end", hideBelow: "md", cell: (d) => d.attempt_count },
    {
      id: "next",
      header: "Next attempt",
      hideBelow: "lg",
      cell: (d) => (d.next_attempt_at ? <TimeDisplay at={d.next_attempt_at} /> : "None"),
    },
  ];
}

function Retry({ delivery }: { delivery: WebhookDelivery }) {
  const { client, permissions } = useShell();
  const refresh = useRefresh();
  const retry = useMutation({
    mutationFn: () => unwrap(retryWebhookDelivery({ client, path: { id: delivery.id } })),
    onSuccess: () => refresh("delivery", "deliveries", "delivery-log"),
  });
  const waiting = isOnItsWay(delivery);
  return (
    <div className="flex flex-col gap-3">
      <PermissionGate allowed={permissions.has("webhooks:write")} reason={CANNOT_WRITE_WEBHOOKS}>
        <Button
          variant="secondary"
          size="sm"
          className="self-start"
          disabled={retry.isPending || waiting}
          onClick={() => retry.mutate()}
        >
          {waiting ? "Sending…" : delivery.status === "succeeded" ? "Send again" : "Retry now"}
        </Button>
      </PermissionGate>
      <ProblemAlert error={retry.error} />
    </div>
  );
}

function Attempts({ delivery }: { delivery: WebhookDeliveryWithAttempts }) {
  if (delivery.attempts.length === 0) return <p className="text-secondary">Not sent yet.</p>;
  return (
    <ol aria-label="Attempts" className="flex flex-col divide-y divide-[var(--border-subtle)]">
      {delivery.attempts.map((attempt) => (
        <li key={attempt.attempt_number} className="flex flex-col gap-1 py-3 first:pt-0">
          <p className="font-medium">
            {attempt.attempt_number}. {attemptResult(attempt)}{" "}
            <span className="font-normal text-secondary">after {attempt.duration_ms.toLocaleString("en")} ms</span>
          </p>
          <TimeDisplay at={attempt.attempted_at} format="full" className="text-caption text-secondary" />
          {attempt.response_body_excerpt ? (
            <details>
              <summary className="w-fit cursor-pointer text-label">What your server answered</summary>
              <pre className="mt-1 max-h-40 overflow-auto rounded-control bg-elevated p-2 font-mono text-code break-all whitespace-pre-wrap">
                {attempt.response_body_excerpt}
              </pre>
            </details>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

/** The delivery named in the URL (`?delivery=wd_…`), over the page, so it can be linked to. */
export function DeliveryDialog() {
  const { client } = useShell();
  const router = useRouter();
  const path = usePath();
  const href = useDeliveryHref();
  const requested = useSearchParams().get("delivery");
  const id = requested !== null && isPublicId(requested, "wd") ? requested : null;
  const query = useApiQuery(
    ["delivery", id],
    () => unwrap(getWebhookDelivery({ client, path: { id: id as string } })),
    { enabled: id !== null, refetchInterval: SENDING_POLL_MS },
  );
  const delivery = query.data;
  return (
    <Dialog open={id !== null} onOpenChange={(open) => (open ? undefined : router.push(href(null)))}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Webhook delivery</DialogTitle>
          <DialogDescription className="font-mono text-code break-all">{id}</DialogDescription>
        </DialogHeader>
        {delivery ? (
          <>
            <Facts
              items={[
                ["Status", <StatusBadge key="s" kind="webhookDelivery" status={delivery.status} />],
                [
                  "Event",
                  // A test event is not in the event log, so it has no page.
                  delivery.event_type === "webhook.ping" ? (
                    "Test event"
                  ) : (
                    <RecordLink key="e" href={path(`developers/events/${delivery.event}`)}>
                      {delivery.event_type}
                    </RecordLink>
                  ),
                ],
                ...(delivery.next_attempt_at && delivery.status === "failed_retrying"
                  ? [["Next attempt", <TimeDisplay key="n" at={delivery.next_attempt_at} format="full" />] as const]
                  : []),
              ]}
            />
            <Attempts delivery={delivery} />
            <Retry delivery={delivery} />
          </>
        ) : query.isError ? (
          <QueryError error={query.error} onRetry={() => void query.refetch()} />
        ) : (
          <DataTableSkeleton label="the delivery" rows={3} />
        )}
      </DialogContent>
    </Dialog>
  );
}
