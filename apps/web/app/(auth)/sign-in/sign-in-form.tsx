"use client";

import { Alert, AlertDescription, Button, Input, Label } from "@centrava/ui/react";
import { type FormEvent, useState } from "react";
import { API_PROXY_PATH } from "../../../lib/api-client";

type Step = "password" | "totp" | "backup";

async function authPost(path: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${API_PROXY_PATH}/v1/auth${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await response.json().catch(() => ({}))) as Record<string, unknown> | null;
  return { status: response.status, body: json ?? {} };
}

/** Plain-language messages; Better Auth's own wording is used only when nothing better is known. */
function messageFor(status: number, body: Record<string, unknown>): string {
  const code = typeof body["code"] === "string" ? body["code"] : "";
  if (status === 429) return "Too many attempts. Wait a minute, then try again.";
  if (code === "EMAIL_NOT_VERIFIED") return "Verify your email address first: we sent you a link.";
  if (code === "INVALID_EMAIL_OR_PASSWORD" || status === 401) return "The email or password is not right.";
  if (code === "INVALID_CODE" || code === "INVALID_BACKUP_CODE") return "That code is not right. Try again.";
  if (status >= 500) return "Centrava could not be reached. Try again in a moment.";
  return typeof body["message"] === "string" ? body["message"] : "Signing in failed. Try again.";
}

export function SignInForm({ next }: { next: string }) {
  const [step, setStep] = useState<Step>("password");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const finish = () => {
    // A full load: the server renders the dashboard with the new session cookie.
    window.location.assign(next);
  };

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      if (step === "password") {
        const result = await authPost("/sign-in/email", {
          email: String(form.get("email") ?? ""),
          password: String(form.get("password") ?? ""),
        });
        if (result.status !== 200) return setError(messageFor(result.status, result.body));
        if (result.body["twoFactorRedirect"] === true) return setStep("totp");
        return finish();
      }
      const code = String(form.get("code") ?? "").replace(/\s+/g, "");
      const result = await authPost(step === "totp" ? "/two-factor/verify-totp" : "/two-factor/verify-backup-code", {
        code,
      });
      if (result.status !== 200) return setError(messageFor(result.status, result.body));
      return finish();
    } catch {
      setError("Centrava could not be reached. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate={false}>
      {error ? (
        <Alert tone="danger" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {step === "password" ? (
        <>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="email">Email</Label>
            <Input id="email" name="email" type="email" autoComplete="username" required autoFocus />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="password">Password</Label>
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
