import type { ComponentProps } from "react";
import { cn } from "../lib/cn.js";

/** Several lines of text, looking like `Input`. */
export function Textarea({ className, rows = 4, ...props }: ComponentProps<"textarea">) {
  return (
    <textarea
      rows={rows}
      data-slot="textarea"
      className={cn(
        "w-full min-w-0 rounded-control border border-strong bg-surface px-3 py-2 text-body text-primary placeholder:text-secondary disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-danger",
        className,
      )}
      {...props}
    />
  );
}
