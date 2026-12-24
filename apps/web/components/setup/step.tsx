import { Check } from "lucide-react";
import type { ReactNode } from "react";

/** One numbered step of a guide, ticked when it is done. */
export function Step({
  number,
  title,
  state,
  children,
}: {
  number: number;
  title: string;
  state: "done" | "current" | "next";
  children?: ReactNode;
}) {
  return (
    <li
      aria-current={state === "current" ? "step" : undefined}
      className="flex gap-4 rounded-card border border-subtle bg-surface p-5"
    >
      <span
        aria-hidden="true"
        className={`flex size-7 shrink-0 items-center justify-center rounded-full text-label font-semibold ${
          state === "done" ? "bg-success-tint text-success" : "bg-elevated text-secondary"
        }`}
      >
        {state === "done" ? <Check className="size-4" /> : number}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <h2 className={`text-section ${state === "next" ? "text-secondary" : ""}`}>
          {title}
          {state === "done" ? <span className="sr-only"> (done)</span> : null}
        </h2>
        {children}
      </div>
    </li>
  );
}
