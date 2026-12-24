"use client";

import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { middleTruncate } from "../lib/chain-id.js";
import { cn } from "../lib/cn.js";
import { CopyButton } from "../primitives/copy-button.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "../primitives/tooltip.js";

export interface ChainValueProps {
  readonly value: string;
  readonly truncate: boolean;
  readonly head: number;
  readonly tail: number;
  /** "address", "transaction hash": used in the copy and explorer labels. */
  readonly noun: string;
  readonly explorerUrl?: string | null | undefined;
  readonly prefix?: ReactNode;
  readonly className?: string | undefined;
}

/** Shared by AddressDisplay and HashDisplay: monospace value, copy button, explorer link. */
export function ChainValue({ value, truncate, head, tail, noun, explorerUrl, prefix, className }: ChainValueProps) {
  const short = truncate ? middleTruncate(value, head, tail) : value;
  const text =
    short === value ? (
      <span className="font-mono text-code break-all">{value}</span>
    ) : (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="font-mono text-code whitespace-nowrap">
            {/* Sighted users see the short form; screen readers get the whole value. */}
            <span aria-hidden="true">{short}</span>
            <span className="sr-only">{value}</span>
          </span>
        </TooltipTrigger>
        <TooltipContent className="max-w-md font-mono break-all">{value}</TooltipContent>
      </Tooltip>
    );
  return (
    <span data-slot="chain-value" className={cn("inline-flex items-center gap-1 text-primary", className)}>
      {prefix}
      {text}
      <CopyButton value={value} label={`Copy ${noun}`} />
      {explorerUrl ? (
        <a
          href={explorerUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex size-6 items-center justify-center rounded-badge text-secondary hover:bg-elevated hover:text-primary"
        >
          <ExternalLink className="size-3.5" aria-hidden="true" />
          <span className="sr-only">View {noun} in explorer (opens in a new tab)</span>
        </a>
      ) : null}
    </span>
  );
}
