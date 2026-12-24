"use client";

import { Button } from "@centrava/ui/react";
import { type FormEvent, useState } from "react";
import { NewPasswordField } from "../../../components/auth/new-password-field";
import { authErrorMessage, authPost } from "../../../lib/auth-client";
import { FormError } from "../auth-parts";

export function ResetPasswordForm({ token }: { token: string }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    const result = await authPost("/reset-password", { token, newPassword: String(form.get("password") ?? "") });
    setBusy(false);
    if (!result.ok) return setError(authErrorMessage(result));
    window.location.assign("/sign-in?reset=1");
  };

  return (
    <form method="post" onSubmit={onSubmit} className="flex flex-col gap-4">
      <FormError message={error} />
      <NewPasswordField label="New password" />
      <Button type="submit" disabled={busy}>
        {busy ? "Saving…" : "Change password"}
      </Button>
    </form>
  );
}
