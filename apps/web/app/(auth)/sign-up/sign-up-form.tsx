"use client";

import { Alert, AlertDescription, AlertTitle, Button, Input, Label } from "@centrava/ui/react";
import { MailCheck } from "lucide-react";
import { type FormEvent, useState } from "react";
import { NewPasswordField } from "../../../components/auth/new-password-field";
import { authErrorMessage, authPost, verifiedCallbackUrl } from "../../../lib/auth-client";
import { FormError } from "../auth-parts";

export function SignUpForm({ next }: { next: string }) {
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [resent, setResent] = useState(false);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "").trim();
    setBusy(true);
    setError(null);
    const result = await authPost("/sign-up/email", {
      name: String(form.get("name") ?? "").trim(),
      email,
      password: String(form.get("password") ?? ""),
      callbackURL: verifiedCallbackUrl(window.location.origin, next),
    });
    setBusy(false);
    if (result.ok) setSentTo(email);
    else setError(authErrorMessage(result));
  };

  const resend = async () => {
    setBusy(true);
    setError(null);
    setResent(false);
    const result = await authPost("/send-verification-email", {
      email: sentTo ?? "",
      callbackURL: verifiedCallbackUrl(window.location.origin, next),
    });
    setBusy(false);
    if (result.ok) setResent(true);
    else setError(authErrorMessage(result));
  };

  if (sentTo !== null) {
    return (
      <div className="flex flex-col gap-4">
        <Alert tone="success">
          <MailCheck aria-hidden="true" />
          <AlertTitle>Check your email</AlertTitle>
          {/* The same words whether or not the address has an account: never reveal which. */}
          <AlertDescription className="text-primary">
            If {sentTo} can be registered, a verification link is on its way. It works for 1 hour. Already have an
            account? Sign in instead.
          </AlertDescription>
        </Alert>
        <FormError message={error} />
        <Button variant="secondary" onClick={() => void resend()} disabled={busy}>
          Send the link again
        </Button>
        {resent ? (
          <p role="status" className="text-label text-secondary">
            Sent. Check your spam folder too.
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <form method="post" onSubmit={onSubmit} className="flex flex-col gap-4">
      <FormError message={error} />
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="name">Your name</Label>
        <Input id="name" name="name" autoComplete="name" required maxLength={100} autoFocus />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="email">Work email</Label>
        <Input id="email" name="email" type="email" autoComplete="email" required />
      </div>
      <NewPasswordField label="Password" />
      <Button type="submit" disabled={busy}>
        {busy ? "Creating your account…" : "Create account"}
      </Button>
    </form>
  );
}
