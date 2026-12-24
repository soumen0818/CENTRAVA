"use client";

import { Button, Input, Label } from "@centrava/ui/react";
import { type FormEvent, useState } from "react";
import { authErrorMessage, authPost } from "../../lib/auth-client";
import { useShell } from "../shell/shell-context";

/**
 * For actions that need a sign-in from the last 10 minutes (`reauthentication_required`): asks for
 * the password, and the second factor when it is on, without leaving the page.
 */
export function SignInAgain({ reason, onDone }: { reason: string; onDone: () => void }) {
  const { user } = useShell();
  const [step, setStep] = useState<"password" | "totp" | "backup">("password");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const typed = String(new FormData(event.currentTarget).get("credential") ?? "");
    setBusy(true);
    setError(null);
    const result = await (step === "password"
      ? authPost("/sign-in/email", { email: user.email, password: typed })
      : authPost(step === "totp" ? "/two-factor/verify-totp" : "/two-factor/verify-backup-code", {
          code: typed.replace(/\s+/g, ""),
        }));
    setBusy(false);
    if (!result.ok) return setError(authErrorMessage(result));
    if (result.body["twoFactorRedirect"] === true) return setStep("totp");
    onDone();
  };

  const label = { password: "Password", totp: "Code from your authenticator app", backup: "Backup code" }[step];
  return (
    <form method="post" onSubmit={onSubmit} aria-label="Sign in again" className="flex flex-col gap-4">
      <p className="text-secondary">
        {reason} You are signing in as <strong className="text-primary">{user.email}</strong>.
      </p>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="credential">{label}</Label>
        <Input
          key={step}
          id="credential"
          name="credential"
          type={step === "password" ? "password" : "text"}
          autoComplete={step === "password" ? "current-password" : "one-time-code"}
          {...(step === "totp" ? { inputMode: "numeric" as const } : {})}
          required
          autoFocus
        />
      </div>
      {error ? (
        <p role="alert" className="text-label text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {step === "password" ? (
          <span />
        ) : (
          <Button
            variant="link"
            onClick={() => {
              setError(null);
              setStep(step === "totp" ? "backup" : "totp");
            }}
          >
            {step === "totp" ? "Use a backup code instead" : "Use the authenticator app instead"}
          </Button>
        )}
        <Button type="submit" disabled={busy}>
          {busy ? "Checking…" : "Continue"}
        </Button>
      </div>
    </form>
  );
}
