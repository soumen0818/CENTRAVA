"use client";

import { getIndexerStatus, type IndexerStatus } from "@centrava/sdk/api";
import { useQuery } from "@tanstack/react-query";
import { unwrap } from "../../lib/api-problem";
import { useShell } from "./shell-context";

/** How often the footer asks the API (the indexer itself polls the network every few seconds). */
export const INDEXER_POLL_MS = 15_000;

type Tone = "success" | "warning" | "danger" | "neutral";

/** Plain-language indexer state (docs/api IndexerStatus). One ledger closes about every 5 seconds. */
export function describeIndexer(status: IndexerStatus): { label: string; tone: Tone } {
  switch (status.status) {
    case "ok":
      return { label: "Indexer up to date", tone: "success" };
    case "behind": {
      const lag = status.lag_ledgers ?? 0;
      const minutes = Math.max(1, Math.round((lag * 5) / 60));
      return { label: `Indexer ${lag} ledgers behind (about ${minutes} min)`, tone: "warning" };
    }
    case "halted":
      return {
        label: `Indexer halted${status.halt_reason ? ` (${status.halt_reason})` : ""}: action needed`,
        tone: "danger",
      };
    case "paused":
      return { label: "Indexer paused by an operator", tone: "warning" };
    case "idle":
      return { label: "Indexer idle: no destination watched yet", tone: "neutral" };
    default:
      return { label: "Indexer status unknown", tone: "neutral" };
  }
}

const DOT: Record<Tone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
  neutral: "bg-[var(--border-strong)]",
};

/** Shared by the footer and pages that wait for the chain (one request for all of them). */
export function useIndexerStatus() {
  const { client, environment, organization, permissions } = useShell();
  return useQuery({
    queryKey: ["indexer-status", organization.id, environment],
    queryFn: () => unwrap(getIndexerStatus({ client })),
    enabled: permissions.has("indexer:read"),
    refetchInterval: INDEXER_POLL_MS,
  });
}

export function IndexerHealth() {
  const allowed = useShell().permissions.has("indexer:read");
  const query = useIndexerStatus();
  if (!allowed) return null;

  const { label, tone } = query.data
    ? describeIndexer(query.data)
    : query.isError
      ? { label: "Indexer status unavailable", tone: "neutral" as const }
      : { label: "Checking the indexer…", tone: "neutral" as const };
  return (
    <div role="status" className="flex items-center gap-2 px-3 py-2 text-caption text-secondary">
      <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${DOT[tone]}`} />
      <span>{label}</span>
    </div>
  );
}
