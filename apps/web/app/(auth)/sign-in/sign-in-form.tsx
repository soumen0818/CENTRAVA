"use client";

import { Button, Input, Label } from "@centrava/ui/react";
import { type FormEvent, useState } from "react";
import { authErrorMessage, authPost, verifiedCallbackUrl } from "../../../lib/auth-client";
import { AuthLink, FormError } from "../auth-parts";

type Step = "password" | "totp" | "backup";

export function SignInForm({ next }: { next: string }) {
  const [step, setStep] = useState<Step>("password");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const send = (form: FormData) => {
    if (step === "password") {
      return authPost("/sign-in/email", {
        email: String(form.get("email") ?? ""),
        password: String(form.get("password") ?? ""),
        // Used only if the address still needs verifying: a new link is sent then.
        callbackURL: verifiedCallbackUrl(window.location.origin, next),
      });
    }
    const code = String(form.get("code") ?? "").replace(/\s+/g, "");
    return authPost(step === "totp" ? "/two-factor/verify-totp" : "/two-factor/verify-backup-code", { code });
  };

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    const result = await send(form);
    setBusy(false);
    if (!result.ok) return setError(authErrorMessage(result));
    if (result.body["twoFactorRedirect"] === true) return setStep("totp");
    // A full load: the server renders the dashboard with the new session cookie.
    window.location.assign(next);
  };

  return (
    <form method="post" onSubmit={onSubmit} className="flex flex-col gap-4">
      <FormError message={error} />
      {step === "password" ? (
        <>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="email">Email</Label>
            <Input id="email" name="email" type="email" autoComplete="username" required autoFocus />
          </div>
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="password">Password</Label>
              <span className="text-label">
                <AuthLink href="/forgot-password">Forgot password?</AuthLink>
              </span>
            </div>
            <Input id="password" name="password" type="password" autoComplete="current-password" required />
          </div>
        </>
      ) : (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="code">{step === "totp" ? "Code from your authenticator app" : "Backup code"}</Label>
          <Input
            key={step}
            id="code"
            name="code"
            required
            autoFocus
            autoComplete="one-time-code"
            {...(step === "totp" ? { inputMode: "numeric" as const, pattern: "[0-9 ]{6,7}" } : {})}
          />
          <Button
            variant="link"
            className="self-start"
            onClick={() => {
              setError(null);
              setStep(step === "totp" ? "backup" : "totp");
            }}
          >
            {step === "totp" ? "Use a backup code instead" : "Use the authenticator app instead"}
          </Button>
        </div>
      )}
      <Button type="submit" disabled={busy}>
        {busy ? "Signing in…" : step === "password" ? "Sign in" : "Verify"}
      </Button>
    </form>
  );
}
