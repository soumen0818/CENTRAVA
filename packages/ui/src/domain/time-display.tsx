"use client";

import { formatLocal, formatRelativeTime, formatUtc } from "../lib/relative-time.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "../primitives/tooltip.js";

export interface TimeDisplayProps {
  /** RFC 3339, as the API sends it. */
  readonly at: string;
  /** `relative` (lists, default): "2 min ago", exact time in a tooltip. `full` (detail views): local time and UTC. */
  readonly format?: "relative" | "full";
  /** For tests. */
  readonly now?: Date;
  readonly className?: string;
}

/** A moment, shown as design-system §7 asks. */
export function TimeDisplay({ at, format = "relative", now, className }: TimeDisplayProps) {
  const date = new Date(at);
  if (format === "full") {
    return (
      <time dateTime={at} className={className}>
        {formatLocal(date)} · {formatUtc(date)}
      </time>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <time dateTime={at} className={className}>
          {formatRelativeTime(date, now)}
        </time>
      </TooltipTrigger>
      <TooltipContent>
        <span className="block">{formatLocal(date)}</span>
        <span className="block">{formatUtc(date)}</span>
      </TooltipContent>
    </Tooltip>
  );
}
