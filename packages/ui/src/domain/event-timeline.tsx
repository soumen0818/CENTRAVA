import { Check, Circle, TriangleExclamationPoint } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../lib/cn.js";
import { TimeDisplay } from "./time-display.js";

export interface TimelineStep {
  readonly id: string;
  readonly title: string;
  readonly state: "done" | "pending" | "problem";
  /** When it happened (RFC 3339). */
  readonly at?: string | null;
  readonly detail?: ReactNode;
}

export interface EventTimelineProps {
  readonly label: string;
  readonly steps: readonly TimelineStep[];
}

const LOOK = {
  done: { icon: Check, className: "bg-success-tint text-success", text: "Done" },
  pending: { icon: Circle, className: "bg-elevated text-secondary", text: "Not yet" },
  problem: { icon: TriangleExclamationPoint, className: "bg-warning-tint text-warning", text: "Needs attention" },
} as const;

/** What happened to a record, in order (design-system §9). State is an icon and text, never colour alone. */
export function EventTimeline({ label, steps }: EventTimelineProps) {
  return (
    <ol aria-label={label} className="flex flex-col">
      {steps.map((step, index) => {
        const look = LOOK[step.state];
        const Icon = look.icon;
        return (
          <li key={step.id} className="flex gap-3">
            <div className="flex flex-col items-center">
              <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-full", look.className)}>
                <Icon aria-hidden="true" className="size-3.5" />
              </span>
              {index < steps.length - 1 ? <span aria-hidden="true" className="w-px flex-1 bg-elevated" /> : null}
            </div>
            <div className={cn("flex min-w-0 flex-col gap-0.5", index < steps.length - 1 && "pb-5")}>
              <p className={cn("font-medium", step.state === "pending" && "text-secondary")}>
                {step.title}
                <span className="sr-only"> ({look.text})</span>
              </p>
              {step.at ? <TimeDisplay at={step.at} format="full" className="text-caption text-secondary" /> : null}
              {step.detail ? <div className="text-secondary">{step.detail}</div> : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
