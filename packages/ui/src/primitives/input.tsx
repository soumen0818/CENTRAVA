import type { ComponentProps } from "react";
import { cn } from "../lib/cn.js";

/** Text input. `border-strong` reaches 3:1 on every surface (WCAG 1.4.11). */
export function Input({ className, type = "text", ...props }: ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "h-9 w-full min-w-0 rounded-control border border-strong bg-surface px-2.5 text-body text-primary placeholder:text-secondary disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-danger",
        className,
      )}
      {...props}
    />
  );
}
