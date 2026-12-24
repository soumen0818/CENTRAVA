"use client";

import {
  Activity,
  Check,
  CircleCheck,
  CircleDot,
  CircleMinus,
  CirclePause,
  CircleQuestionMark,
  CircleX,
  Clock,
  Hourglass,
  type LucideIcon,
  OctagonExclamationPoint,
  OctagonX,
  RefreshCw,
  Scale,
  Search,
  Timer,
  TriangleExclamationPoint,
} from "lucide-react";
import { Badge } from "../primitives/badge.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "../primitives/tooltip.js";
import { type StatusIcon, type StatusKind, type StatusOf, statusDefinition } from "../status.js";

const ICONS: Record<StatusIcon, LucideIcon> = {
  Activity,
  Check,
  CircleCheck,
  CircleDot,
  CircleMinus,
  CirclePause,
  CircleQuestionMark,
  CircleX,
  Clock,
  Hourglass,
  OctagonExclamationPoint,
  OctagonX,
  RefreshCw,
  Scale,
  Search,
  Timer,
  TriangleExclamationPoint,
};

export interface StatusBadgeProps<K extends StatusKind> {
  readonly kind: K;
  readonly status: StatusOf<K>;
  readonly className?: string;
}

/** A status from the vocabulary (design-system §8): icon + label, explanation on hover. */
export function StatusBadge<K extends StatusKind>({ kind, status, className }: StatusBadgeProps<K>) {
  const definition = statusDefinition(kind, status);
  const Icon = ICONS[definition.icon];
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge tone={definition.tone} className={className} data-status={status}>
          <Icon aria-hidden="true" strokeWidth={1.75} />
          {definition.label}
        </Badge>
      </TooltipTrigger>
      <TooltipContent>{definition.description}</TooltipContent>
    </Tooltip>
  );
}
