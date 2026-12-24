"use client";

import { amountParts, amountText } from "../lib/amount-format.js";
import { cn } from "../lib/cn.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "../primitives/tooltip.js";

export interface AmountDisplayProps {
  /** Raw integer units as a decimal string (the API's `amount`). */
  readonly raw: string;
  /** The asset's decimals (7 for Stellar assets). */
  readonly decimals: number;
  /** Asset code shown next to the number, always. */
  readonly asset: string;
  /** `full` (detail views, default): every decimal. `trimmed` (lists): trailing zeros dropped. */
  readonly precision?: "full" | "trimmed";
  readonly className?: string;
}

/**
 * Money, exactly (design-system §7): integer arithmetic only, tabular numerals, a real minus
 * sign, the asset code always visible. The tooltip shows the full-precision value and raw units.
 */
export function AmountDisplay({ raw, decimals, asset, precision = "full", className }: AmountDisplayProps) {
  const parts = amountParts(raw, decimals, { trim: precision === "trimmed" });
  const shown = `${amountText(parts)} ${asset}`;
  const full = `${amountText(amountParts(raw, decimals, { trim: false }))} ${asset}`;
  const hidesDigits = shown !== full;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-slot="amount"
          className={cn("font-medium whitespace-nowrap tabular-nums", className)}
          // Keyboard users can reach the exact value when the list view shortened it.
          {...(hidesDigits ? { tabIndex: 0 } : {})}
        >
          {shown}
        </span>
      </TooltipTrigger>
      <TooltipContent>
        <span className="block tabular-nums">Exact: {full}</span>
        <span className="block font-mono tabular-nums">Raw units: {parts.raw}</span>
      </TooltipContent>
    </Tooltip>
  );
}
