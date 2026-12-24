"use client";

import { type AriaAttributes, cloneElement, type MouseEvent, type ReactElement, useId } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "../primitives/tooltip.js";

interface GatedProps extends AriaAttributes {
  onClick?: (event: MouseEvent<HTMLElement>) => void;
}

export interface PermissionGateProps {
  /** Whether the current member may perform the action (from their role). */
  readonly allowed: boolean;
  /** Why not, naming the role: "Only admins and owners can revoke API keys." */
  readonly reason: string;
  /** `disable` (default): visible but inert, reason on hover and focus. `hide`: not rendered. */
  readonly mode?: "disable" | "hide";
  /** One interactive element, usually a <Button>. */
  readonly children: ReactElement<GatedProps>;
}

/**
 * Hides or disables actions the member's role does not allow (ux-and-information-architecture
 * §2). Convenience only: the server enforces every permission regardless.
 *
 * Disabled actions stay focusable (`aria-disabled`, not `disabled`) so keyboard and
 * screen-reader users can still learn why they are unavailable.
 */
export function PermissionGate({ allowed, reason, mode = "disable", children }: PermissionGateProps) {
  const reasonId = useId();
  if (allowed) return children;
  if (mode === "hide") return null;
  const inert = cloneElement(children, {
    "aria-disabled": true,
    "aria-describedby": reasonId,
    onClick: (event: MouseEvent<HTMLElement>) => {
      event.preventDefault();
      event.stopPropagation();
    },
  });
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>{inert}</TooltipTrigger>
        <TooltipContent>{reason}</TooltipContent>
      </Tooltip>
      <span id={reasonId} className="sr-only">
        {reason}
      </span>
    </>
  );
}
