"use client";

import { EyeOff, TriangleExclamationPoint } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { cn } from "../lib/cn.js";
import { Alert, AlertDescription, AlertTitle } from "../primitives/alert.js";
import { Button } from "../primitives/button.js";
import { CopyButton } from "../primitives/copy-button.js";

export interface SecretRevealProps {
  /** The secret, as returned once by the API. Shown until the user confirms they stored it. */
  readonly secret: string;
  /** What it is, in sentence case: "API key", "Webhook signing secret". */
  readonly name: string;
  /** Called once the user confirms; drop the secret from your state here. */
  readonly onDone: () => void;
  readonly className?: string;
}

/**
 * Shows a secret exactly once (design-system §9). The user must confirm they stored it; after
 * that it is gone from the page and cannot be shown again. Leaving the page before confirming
 * asks the browser to warn first.
 */
export function SecretReveal({ secret, name, onDone, className }: SecretRevealProps) {
  const [stored, setStored] = useState(false);
  const [done, setDone] = useState(false);
  const checkboxId = useId();

  useEffect(() => {
    if (done) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [done]);

  if (done) {
    return (
      <Alert className={className}>
        <EyeOff aria-hidden="true" />
        <AlertTitle>{name} hidden</AlertTitle>
        <AlertDescription>
          It cannot be shown again. If you lost it, create a new one and revoke this one.
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <div data-slot="secret-reveal" className={cn("flex flex-col gap-4", className)}>
      <Alert tone="warning">
        <TriangleExclamationPoint aria-hidden="true" />
        <AlertTitle>Copy your {name.toLowerCase()} now</AlertTitle>
        <AlertDescription>This is the only time it is shown. Centrava stores only a protected copy.</AlertDescription>
      </Alert>
      <div className="flex items-center gap-2 rounded-control border border-strong bg-elevated px-3 py-2">
        <code className="min-w-0 flex-1 font-mono text-code break-all text-primary select-all">{secret}</code>
        <CopyButton value={secret} label={`Copy ${name.toLowerCase()}`} />
      </div>
      <label htmlFor={checkboxId} className="flex cursor-pointer items-center gap-2 text-body text-primary">
        <input
          id={checkboxId}
          type="checkbox"
          checked={stored}
          onChange={(event) => setStored(event.target.checked)}
          className="size-4 accent-accent"
        />
        I have stored it somewhere safe
      </label>
      <div>
        <Button
          disabled={!stored}
          onClick={() => {
            setDone(true);
            onDone();
          }}
        >
          Done
        </Button>
      </div>
    </div>
  );
}
