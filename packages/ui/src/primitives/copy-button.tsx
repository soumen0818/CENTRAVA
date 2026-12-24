"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "../lib/cn.js";

export interface CopyButtonProps {
  /** The text written to the clipboard. Never rendered or put in an attribute. */
  readonly value: string;
  /** What is copied, for screen readers: "Copy address". */
  readonly label: string;
  readonly className?: string;
}

/** Copies a value and confirms it for sighted and screen-reader users alike. */
export function CopyButton({ value, label, className }: CopyButtonProps) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
    } catch {
      setState("failed");
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 2000);
  };

  return (
    <>
      <button
        type="button"
        onClick={copy}
        aria-label={label}
        className={cn(
          "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-badge text-secondary hover:bg-elevated hover:text-primary",
          className,
        )}
      >
        {state === "copied" ? (
          <Check className="size-3.5 text-success" aria-hidden="true" />
        ) : (
          <Copy className="size-3.5" aria-hidden="true" />
        )}
      </button>
      <span className="sr-only" aria-live="polite">
        {state === "copied" ? "Copied" : state === "failed" ? "Could not copy. Select the text and copy it." : ""}
      </span>
    </>
  );
}
