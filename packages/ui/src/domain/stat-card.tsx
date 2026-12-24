import type { ReactNode } from "react";
import { cn } from "../lib/cn.js";
import { Skeleton } from "../primitives/skeleton.js";

export interface StatCardProps {
  readonly label: string;
  /** Undefined while loading. */
  readonly value: ReactNode | undefined;
  /** What the number covers, or a link to the records behind it. */
  readonly detail?: ReactNode;
  readonly className?: string;
}

/** One key number (design-system §9). */
export function StatCard({ label, value, detail, className }: StatCardProps) {
  return (
    <div
      data-slot="stat-card"
      className={cn("flex flex-col gap-1 rounded-card border border-subtle bg-surface p-4", className)}
    >
      <h3 className="text-label text-secondary">{label}</h3>
      <div className="text-title tabular-nums text-primary">
        {value === undefined ? <Skeleton className="h-7 w-24" /> : value}
      </div>
      {detail ? <div className="text-caption text-secondary">{detail}</div> : null}
    </div>
  );
}
