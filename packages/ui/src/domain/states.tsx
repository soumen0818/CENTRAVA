"use client";

import { RotateCw, Timer, TriangleExclamationPoint } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../lib/cn.js";
import { formatRelativeTime, formatUtc } from "../lib/relative-time.js";
import { Alert, AlertDescription, AlertTitle } from "../primitives/alert.js";
import { Button } from "../primitives/button.js";
import { CopyButton } from "../primitives/copy-button.js";
import { statusDefinition } from "../status.js";

// Every data view has loading, empty, error, stale and permission-limited states
// (ux-and-information-architecture §4). Loading uses <Skeleton>.

export interface EmptyStateProps {
  readonly icon?: ReactNode;
  readonly title: string;
  /** What will appear here and how to make it happen. */
  readonly description: ReactNode;
  readonly action?: ReactNode;
  readonly className?: string;
}

export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div data-slot="empty-state" className={cn("flex flex-col items-center gap-3 px-6 py-12 text-center", className)}>
      {icon ? (
        <div className="flex size-10 items-center justify-center rounded-card bg-elevated text-secondary [&_svg]:size-5">
          {icon}
        </div>
      ) : null}
      <h3 className="text-section text-primary">{title}</h3>
      <div className="max-w-md text-body text-secondary">{description}</div>
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

export interface ErrorStateProps {
  readonly title?: string;
  /** What happened, why, and what to do next. */
  readonly message: ReactNode;
  /** The API's request ID, for support. */
  readonly requestId?: string | null;
  readonly onRetry?: () => void;
  readonly className?: string;
}

export function ErrorState({
  title = "This could not be loaded",
  message,
  requestId,
  onRetry,
  className,
}: ErrorStateProps) {
  return (
    <Alert tone="danger" role="alert" className={className}>
      <TriangleExclamationPoint aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="flex flex-col gap-2 text-primary">
        <div>{message}</div>
        {requestId ? (
          <span className="inline-flex items-center gap-1 text-caption text-secondary">
            Request ID <code className="font-mono text-primary">{requestId}</code>
            <CopyButton value={requestId} label="Copy request ID" />
          </span>
        ) : null}
        {onRetry ? (
          <div>
            <Button variant="secondary" size="sm" onClick={onRetry}>
              <RotateCw aria-hidden="true" />
              Try again
            </Button>
          </div>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

export interface StaleDataNoticeProps {
  /** The indexer's status from `GET /v1/indexer/status` (anything but `ok`). */
  readonly status: "behind" | "halted" | "paused" | "unknown";
  /** The last ledger the data includes. */
  readonly ledger: number;
  /** When that ledger closed. */
  readonly asOf: Date;
  /** For tests and server rendering. */
  readonly now?: Date;
  readonly className?: string;
}

/** "Data current to ledger N, 4 min ago": shown on financial pages while the indexer lags. */
export function StaleDataNotice({ status, ledger, asOf, now, className }: StaleDataNoticeProps) {
  const definition = statusDefinition("indexer", status);
  return (
    <Alert tone={status === "halted" ? "danger" : "warning"} className={className} data-slot="stale-data-notice">
      <Timer aria-hidden="true" />
      <AlertTitle>
        Data current to ledger {ledger.toLocaleString("en")},{" "}
        <time dateTime={asOf.toISOString()} title={formatUtc(asOf)}>
          {formatRelativeTime(asOf, now)}
        </time>
      </AlertTitle>
      <AlertDescription className="text-primary">
        Indexer {definition.label.toLowerCase()}: {definition.description}
      </AlertDescription>
    </Alert>
  );
}
