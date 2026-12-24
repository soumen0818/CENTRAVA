"use client";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@centrava/ui/react";
import { type ReactNode, useState } from "react";
import { ApiProblem } from "../../lib/api-problem";
import { ProblemAlert } from "../setup/problem-alert";
import { SignInAgain } from "./sign-in-again";

/**
 * Sensitive actions need a sign-in from the last 10 minutes. When the API says so, this asks for it;
 * `retry` then runs the action again. Null for every other error. Fits `ConfirmActionDialog.recover`.
 */
export function askToSignInAgain(cause: unknown, retry: () => void): ReactNode {
  if (!(cause instanceof ApiProblem) || cause.code !== "reauthentication_required") return null;
  return <SignInAgain reason="For safety, this needs a sign-in from the last 10 minutes." onDone={retry} />;
}

/** Runs an action from a form, and runs it again with the same input after signing in again. */
export function useSensitiveAction<Input, Result>(
  action: (input: Input) => Promise<Result>,
  onSuccess: (result: Result) => void,
) {
  const [failed, setFailed] = useState<{ error: Error; input: Input } | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (input: Input) => {
    if (busy) return;
    setFailed(null);
    setBusy(true);
    try {
      onSuccess(await action(input));
    } catch (cause) {
      setFailed({ error: cause as Error, input });
    } finally {
      setBusy(false);
    }
  };
  const signIn = failed === null ? null : askToSignInAgain(failed.error, () => void run(failed.input));
  return {
    submit: (input: Input) => void run(input),
    busy,
    /** The sign-in form while it is needed, else null. */
    signIn,
    problem: signIn === null ? <ProblemAlert error={failed?.error ?? null} /> : null,
    reset: () => setFailed(null),
  };
}

/** A dialog with a form for a sensitive action. What was typed survives signing in again. */
export function FormDialog<Input, Result>({
  open,
  onOpenChange,
  title,
  description,
  action,
  onSuccess,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  action: (input: Input) => Promise<Result>;
  onSuccess: (result: Result) => void;
  children: (form: { submit: (input: Input) => void; busy: boolean }) => ReactNode;
}) {
  const { submit, busy, signIn, problem, reset } = useSensitiveAction(action, (result) => {
    onOpenChange(false);
    onSuccess(result);
  });
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent closable={!busy}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {signIn}
        <div hidden={signIn !== null} className="flex flex-col gap-4 [&[hidden]]:hidden">
          {problem}
          {children({ submit, busy })}
        </div>
      </DialogContent>
    </Dialog>
  );
}
