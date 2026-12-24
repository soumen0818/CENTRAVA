"use client";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, SecretReveal } from "@centrava/ui/react";
import { type ReactNode, useState } from "react";
import { useSensitiveAction } from "../auth/sensitive-action";

interface Props<Input, Result extends { readonly secret: string }> {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description: string;
  /** What the secret is: "API key". */
  readonly secretName: string;
  readonly action: (input: Input) => Promise<Result>;
  /** The secret exists now: refresh lists. */
  readonly onCreated: () => void;
  /** The person confirmed they stored the secret. */
  readonly onStored?: (result: Omit<Result, "secret">) => void;
  readonly children: (form: { submit: (input: Input) => void; busy: boolean; problem: ReactNode }) => ReactNode;
}

/**
 * A form whose answer holds a secret that is shown once. The secret lives only in this component's
 * state, never in the query cache, and the dialog cannot be closed by accident while it is shown.
 */
export function SecretDialog<Input, Result extends { readonly secret: string }>({
  open,
  onOpenChange,
  title,
  description,
  secretName,
  action,
  onCreated,
  onStored,
  children,
}: Props<Input, Result>) {
  const [result, setResult] = useState<Result | null>(null);
  const { submit, busy, problem, signIn, reset } = useSensitiveAction(action, (created) => {
    setResult(created);
    onCreated();
  });
  const close = () => {
    reset();
    onOpenChange(false);
  };
  // While the request runs too: closing then would lose the secret in its answer.
  const locked = busy || result !== null;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else if (!locked) close();
      }}
    >
      <DialogContent closable={!locked}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {result ? (
          <SecretReveal
            name={secretName}
            secret={result.secret}
            onDone={() => {
              const { secret: _, ...rest } = result;
              setResult(null);
              close();
              onStored?.(rest);
            }}
          />
        ) : (
          <>
            {signIn}
            {/* Stays mounted, so what was typed is still there after signing in again. */}
            <div hidden={signIn !== null}>{children({ submit, busy, problem })}</div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
