"use client";

import { FlaskConical, Lock, TriangleExclamationPoint } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { Alert, AlertDescription } from "../primitives/alert.js";
import { Badge } from "../primitives/badge.js";
import { Button } from "../primitives/button.js";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "../primitives/dialog.js";
import { Input } from "../primitives/input.js";
import { ENVIRONMENT_LABELS, type EnvironmentName } from "./environment.js";

export interface ConfirmActionDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Names the object and environment: "Revoke API key 'Backend prod' in Testnet?" */
  readonly title: string;
  /** What happens, and whether it can be undone. */
  readonly description: ReactNode;
  /** The action, as a verb: "Revoke key". */
  readonly confirmLabel: string;
  /** Leave it out for what belongs to the whole organization (members, settings). */
  readonly environment?: EnvironmentName;
  /** `danger` for destructive actions (default). */
  readonly tone?: "danger" | "primary";
  /** Type-to-confirm: the user must type this exactly (for example the object's name). */
  readonly confirmationText?: string;
  /** May be async; the dialog stays open and shows the error if it throws. */
  readonly onConfirm: () => void | Promise<void>;
  /**
   * What to show instead of the error when the person can fix its cause here, such as signing in
   * again; `retry` runs the action once more. Null or undefined: show the error.
   */
  readonly recover?: (cause: unknown, retry: () => void) => ReactNode;
}

/**
 * Confirmation for sensitive actions (design-system §9). Focus starts on Cancel, outside clicks
 * do nothing, Esc cancels. Mainnet is repeated inside the dialog (design-system §7).
 */
export function ConfirmActionDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  environment,
  tone = "danger",
  confirmationText,
  onConfirm,
  recover,
}: ConfirmActionDialogProps) {
  const [typed, setTyped] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<ReactNode>(null);
  const inputId = useId();
  const confirmed = confirmationText === undefined || typed === confirmationText;

  const change = (next: boolean) => {
    if (pending) return;
    if (!next) {
      setTyped("");
      setError(null);
      setRecovery(null);
    }
    onOpenChange(next);
  };

  const confirm = async () => {
    if (!confirmed || pending) return;
    setPending(true);
    setError(null);
    setRecovery(null);
    try {
      await onConfirm();
      setTyped("");
      onOpenChange(false);
    } catch (cause) {
      const help = recover?.(cause, () => void confirm()) ?? null;
      setRecovery(help);
      if (help === null) {
        setError(cause instanceof Error && cause.message ? cause.message : "The action failed. Try again.");
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={change}>
      <AlertDialogContent>
        <div className="flex flex-col gap-2">
          {environment ? (
            <Badge tone={environment === "mainnet" ? "outline" : "warning"}>
              {environment === "mainnet" ? (
                <Lock aria-hidden="true" strokeWidth={1.75} />
              ) : (
                <FlaskConical aria-hidden="true" strokeWidth={1.75} />
              )}
              {ENVIRONMENT_LABELS[environment]}
            </Badge>
          ) : null}
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div>{description}</div>
          </AlertDialogDescription>
        </div>
        {environment === "mainnet" ? (
          <Alert tone="danger">
            <TriangleExclamationPoint aria-hidden="true" />
            <AlertDescription className="text-primary">
              This affects Mainnet: real funds and real customers.
            </AlertDescription>
          </Alert>
        ) : null}
        {recovery}
        {confirmationText !== undefined && recovery === null ? (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={inputId} className="text-label text-primary">
              Type <strong className="font-mono">{confirmationText}</strong> to confirm
            </label>
            <Input
              id={inputId}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void confirm();
              }}
              autoComplete="off"
              spellCheck={false}
              disabled={pending}
            />
          </div>
        ) : null}
        {error ? (
          <Alert tone="danger" role="alert">
            <TriangleExclamationPoint aria-hidden="true" />
            <AlertDescription className="text-primary">{error}</AlertDescription>
          </Alert>
        ) : null}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <AlertDialogCancel asChild>
            <Button variant="secondary" disabled={pending}>
              Cancel
            </Button>
          </AlertDialogCancel>
          {recovery === null ? (
            <Button variant={tone} disabled={!confirmed || pending} onClick={() => void confirm()}>
              {pending ? "Working…" : confirmLabel}
            </Button>
          ) : null}
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
