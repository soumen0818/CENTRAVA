/**
 * Status vocabulary: the single source of labels, icons, tones and explanations for every
 * status the dashboard shows (design-system §8). Keys are the API's values; a test in apps/web
 * keeps them identical to the enums in @centrava/schemas.
 *
 * Rule: status is never conveyed by colour alone. Every status has a label and an icon.
 */
export type StatusTone = "success" | "warning" | "danger" | "info" | "neutral";

/** Lucide icon names (lucide-react 1.x, PascalCase). */
export type StatusIcon =
  | "Activity"
  | "Check"
  | "CircleCheck"
  | "CircleDot"
  | "CircleMinus"
  | "CirclePause"
  | "CircleQuestionMark"
  | "CircleX"
  | "Clock"
  | "Hourglass"
  | "OctagonExclamationPoint"
  | "OctagonX"
  | "RefreshCw"
  | "Scale"
  | "Search"
  | "Timer"
  | "TriangleExclamationPoint";

export interface StatusDefinition {
  readonly label: string;
  readonly icon: StatusIcon;
  readonly tone: StatusTone;
  /** Plain-language explanation for the tooltip and docs. */
  readonly description: string;
}

export const STATUS_VOCABULARY = {
  deposit: {
    credited: {
      label: "Credited",
      icon: "CircleCheck",
      tone: "success",
      description: "Funds arrived on-chain and were added to the customer's balance in the ledger.",
    },
    unmatched: {
      label: "Unmatched",
      icon: "CircleQuestionMark",
      tone: "warning",
      description:
        "Funds arrived on-chain but could not be safely assigned to a customer. They are held in suspense for review.",
    },
    failed: {
      label: "Failed",
      icon: "CircleX",
      tone: "danger",
      description: "Centrava could not process this event. Funds are not credited. See the exception.",
    },
  },
  reconciliation: {
    reconciled: {
      label: "Reconciled",
      icon: "Scale",
      tone: "success",
      description: "Included in a reconciliation run where on-chain holdings matched the ledger.",
    },
    unreconciled: {
      label: "Not yet reconciled",
      icon: "Clock",
      tone: "neutral",
      description: "Not covered by a completed reconciliation run yet.",
    },
    discrepancy: {
      label: "Discrepancy",
      icon: "TriangleExclamationPoint",
      tone: "danger",
      description: "A reconciliation run covering this record found a mismatch.",
    },
  },
  reconciliationRun: {
    running: {
      label: "In progress",
      icon: "Hourglass",
      tone: "info",
      description: "Balances are being read and compared. Usually done within seconds.",
    },
    matched: {
      label: "Matched",
      icon: "Scale",
      tone: "success",
      description: "Every balance on the network equals the ledger exactly.",
    },
    discrepancy: {
      label: "Discrepancy",
      icon: "TriangleExclamationPoint",
      tone: "danger",
      description: "Something differs. Each difference has an exception.",
    },
    incomplete: {
      label: "Not compared",
      icon: "Timer",
      tone: "warning",
      description: "The indexer had not read the network far enough, so nothing was compared.",
    },
    failed: {
      label: "Failed",
      icon: "CircleX",
      tone: "danger",
      description: "Nothing was compared. This is not a match and not a discrepancy.",
    },
  },
  severity: {
    info: { label: "Info", icon: "CircleDot", tone: "neutral", description: "Good to know. Nothing is wrong." },
    warning: {
      label: "Warning",
      icon: "TriangleExclamationPoint",
      tone: "warning",
      description: "Needs attention, but the ledger is correct.",
    },
    critical: {
      label: "Critical",
      icon: "OctagonExclamationPoint",
      tone: "danger",
      description: "Records may be missing or wrong. Look at it first.",
    },
  },
  exception: {
    open: { label: "Open", icon: "CircleDot", tone: "warning", description: "Needs someone to look at it." },
    investigating: {
      label: "Investigating",
      icon: "Search",
      tone: "info",
      description: "Someone is looking at it.",
    },
    resolved: { label: "Resolved", icon: "Check", tone: "success", description: "Fixed. Closing is final." },
    dismissed: {
      label: "Dismissed",
      icon: "CircleMinus",
      tone: "neutral",
      description: "Closed without action (not a real problem). Closing is final.",
    },
  },
  webhookDelivery: {
    pending: {
      label: "Queued",
      icon: "Hourglass",
      tone: "neutral",
      description: "Waiting to be sent (new, or retried by hand).",
    },
    succeeded: {
      label: "Delivered",
      icon: "Check",
      tone: "success",
      description: "Your endpoint answered with a 2xx status.",
    },
    failed_retrying: {
      label: "Retrying",
      icon: "RefreshCw",
      tone: "warning",
      description: "The last attempt failed. Centrava retries automatically for about 27 hours.",
    },
    failed: {
      label: "Failed",
      icon: "CircleX",
      tone: "danger",
      description:
        "Your endpoint refused it (a 4xx other than 408 and 429, or a redirect), or a manual retry failed. Not retried automatically.",
    },
    dead: {
      label: "Failed permanently",
      icon: "OctagonX",
      tone: "danger",
      description: "Failed 8 times over about 27 hours. Not retried automatically; you can retry by hand.",
    },
  },
  webhookEndpoint: {
    enabled: { label: "Enabled", icon: "CircleCheck", tone: "success", description: "Receives events." },
    disabled: {
      label: "Paused",
      icon: "CirclePause",
      tone: "neutral",
      description: "Paused by your team. Events that happen meanwhile are not sent to it later.",
    },
    auto_disabled: {
      label: "Stopped",
      icon: "OctagonExclamationPoint",
      tone: "danger",
      description:
        "Stopped by Centrava: the endpoint answered 410 Gone, or every delivery failed for 5 days. Enable it once it is fixed.",
    },
    archived: {
      label: "Deleted",
      icon: "CircleMinus",
      tone: "neutral",
      description: "Receives nothing more. Its delivery log is kept.",
    },
  },
  apiKey: {
    active: { label: "Active", icon: "CircleCheck", tone: "success", description: "Works now." },
    revoked: { label: "Revoked", icon: "CircleX", tone: "neutral", description: "Stopped by your team. Final." },
    expired: { label: "Expired", icon: "Timer", tone: "neutral", description: "Reached its expiry date. Final." },
  },
  destination: {
    active: {
      label: "Active",
      icon: "CircleCheck",
      tone: "success",
      description: "New deposit addresses can be made.",
    },
    allocation_paused: {
      label: "Paused",
      icon: "CirclePause",
      tone: "warning",
      description: "No new deposit addresses. Existing ones keep working, and payments are still recorded.",
    },
    archived: {
      label: "Archived",
      icon: "CircleMinus",
      tone: "neutral",
      description: "Final. Nothing can be changed, but payments are still recorded.",
    },
  },
  indexer: {
    ok: { label: "Healthy", icon: "Activity", tone: "success", description: "Reading the network in real time." },
    behind: {
      label: "Delayed",
      icon: "Timer",
      tone: "warning",
      description: "Reading is behind the network. Deposits show up late, but none are lost.",
    },
    halted: {
      label: "Stopped",
      icon: "OctagonExclamationPoint",
      tone: "danger",
      description: "Reading stopped for safety. An operator must act before new deposits appear.",
    },
    paused: {
      label: "Paused",
      icon: "CirclePause",
      tone: "neutral",
      description: "Paused by an operator. New deposits appear after it resumes.",
    },
    idle: {
      label: "Idle",
      icon: "CircleMinus",
      tone: "neutral",
      description: "No destination is watched yet. Add a destination to start receiving deposits.",
    },
    unknown: {
      label: "Unknown",
      icon: "CircleQuestionMark",
      tone: "warning",
      description: "The indexer's position could not be read just now.",
    },
  },
} as const satisfies Record<string, Record<string, StatusDefinition>>;

export type StatusKind = keyof typeof STATUS_VOCABULARY;
export type StatusOf<K extends StatusKind> = keyof (typeof STATUS_VOCABULARY)[K] & string;

export function statusDefinition<K extends StatusKind>(kind: K, status: StatusOf<K>): StatusDefinition {
  return (STATUS_VOCABULARY[kind] as Record<string, StatusDefinition>)[status] as StatusDefinition;
}
