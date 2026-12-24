import type { ComponentProps } from "react";
import { cn } from "../lib/cn.js";

/** Loading placeholder. Pulses only when the user allows motion. */
export function Skeleton({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      aria-hidden="true"
      className={cn("rounded-control bg-[var(--border-subtle)] motion-safe:animate-pulse", className)}
      {...props}
    />
  );
}
