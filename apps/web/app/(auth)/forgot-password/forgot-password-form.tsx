"use client";

import { Alert, AlertDescription, AlertTitle, Button, Input, Label } from "@centrava/ui/react";
import { MailCheck } from "lucide-react";
import { type FormEvent, useState } from "react";
import { authErrorMessage, authPost } from "../../../lib/auth-client";
import { FormError } from "../auth-parts";

export function ForgotPasswordForm() {
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    const result = await authPost("/request-password-reset", {
      email: String(form.get("email") ?? "").trim(),
      redirectTo: new URL("/reset-password", window.location.origin).toString(),
    });
    setBusy(false);
    if (result.ok) setSent(true);
    else setError(authErrorMessage(result));
  };

  if (sent) {
    return (
      <Alert tone="success">
        <MailCheck aria-hidden="true" />
        <AlertTitle>Check your email</AlertTitle>
        <AlertDescription className="text-primary">
          If an account uses that address, a reset link is on its way. It works for 1 hour.
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <form method="post" onSubmit={onSubmit} className="flex flex-col gap-4">
      <FormError message={error} />
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="email">Email</Label>
        <Input id="email" name="email" type="email" autoComplete="username" required autoFocus />
      </div>
      <Button type="submit" disabled={busy}>
        {busy ? "Sending…" : "Email me a reset link"}
      </Button>
    </form>
  );
}
