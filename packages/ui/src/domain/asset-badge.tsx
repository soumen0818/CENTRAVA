"use client";

import { TriangleExclamationPoint } from "lucide-react";
import { cn } from "../lib/cn.js";
import { Badge } from "../primitives/badge.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "../primitives/tooltip.js";

export interface AssetBadgeProps {
  /** Asset code: `USDC`, `XLM`. */
  readonly code: string;
  /** Issuer's home domain when known: `centre.io`. */
  readonly issuerDomain?: string | null;
  /**
   * True when the token contract is the derived Stellar Asset Contract on the allow-list. Anything
   * else is shown as unverified: it can never create a deposit (fake-token defence).
   */
  readonly verified: boolean;
  readonly className?: string;
}

export function AssetBadge({ code, issuerDomain, verified, className }: AssetBadgeProps) {
  return (
    <span data-slot="asset" className={cn("inline-flex items-center gap-1.5", className)}>
      <span className="font-medium text-primary">{code}</span>
      {issuerDomain ? <span className="text-caption text-secondary">{issuerDomain}</span> : null}
      {verified ? null : (
        <Tooltip>
          <TooltipTrigger asChild>
            <Badge tone="warning" tabIndex={0}>
              <TriangleExclamationPoint aria-hidden="true" strokeWidth={1.75} />
              Unverified
            </Badge>
          </TooltipTrigger>
          <TooltipContent>
            This token contract is not an allow-listed Stellar Asset Contract. Payments in it are never credited.
          </TooltipContent>
        </Tooltip>
      )}
    </span>
  );
}
