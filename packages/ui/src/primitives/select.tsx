import type { ComponentProps } from "react";
import { cn } from "../lib/cn.js";

/** The browser's own select: keyboard, screen-reader and mobile support come for free. */
export function Select({ className, ...props }: ComponentProps<"select">) {
  return (
    <select
      data-slot="select"
      className={cn(
        "h-9 w-full min-w-0 rounded-control border border-strong bg-surface px-2 text-body text-primary disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-danger",
        className,
      )}
      {...props}
    />
  );
}
