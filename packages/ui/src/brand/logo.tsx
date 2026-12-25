import type { ComponentProps } from "react";
import { cn } from "../lib/cn.js";
import { MARK_LOWER, MARK_UPPER, MARK_VIEW_BOX } from "./geometry.js";

export interface LogoMarkProps extends Omit<ComponentProps<"svg">, "children"> {
  /** `mono` draws both halves in the text colour, for places where one colour is all there is. */
  readonly variant?: "color" | "mono";
  /** The accessible name. Leave it out where the name "Centrava" stands beside the mark. */
  readonly label?: string;
}

/** The symbol alone. The colours follow the theme. Not below 16 px. */
export function LogoMark({ variant = "color", label, className, ...props }: LogoMarkProps) {
  return (
    <svg
      data-slot="logo-mark"
      viewBox={MARK_VIEW_BOX}
      className={cn("size-6 shrink-0 text-primary", className)}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      {...props}
    >
      <path d={MARK_UPPER} fill="currentColor" />
      <path d={MARK_LOWER} fill={variant === "color" ? "var(--accent)" : "currentColor"} />
    </svg>
  );
}

export interface LogoProps extends ComponentProps<"span"> {
  readonly variant?: LogoMarkProps["variant"];
}

/** The symbol and the name, side by side. The text size sets the size of both. */
export function Logo({ variant = "color", className, ...props }: LogoProps) {
  return (
    <span
      data-slot="logo"
      className={cn("inline-flex items-center gap-[0.38em] text-[1.125rem] leading-none text-primary", className)}
      {...props}
    >
      <LogoMark variant={variant} className="size-[1.34em] text-current" />
      <span className="font-semibold tracking-[-0.04em]">Centrava</span>
    </span>
  );
}
