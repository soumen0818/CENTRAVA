"use client";

import {
  Alert,
  AlertDescription,
  Button,
  CopyButton,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  QrCode,
} from "@centrava/ui/react";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { type AuthResult, authErrorMessage, authPost } from "../../lib/auth-client";

// Two-factor authentication with an authenticator app (TOTP). These parts do not use the shell: a
// member whose organization requires it sets it up before the shell opens (two-factor-required.tsx).

/** One field and a button, sent to Better Auth. */
function CredentialForm({
  label,
  kind,
  submitLabel,
  variant = "primary",
  send,
  onSuccess,
}: {
  label: string;
  kind: "password" | "code";
  submitLabel: string;
  variant?: "primary" | "danger";
  send: (typed: string) => Promise<AuthResult>;
  onSuccess: (body: AuthResult["body"]) => void;
}) {
  const id = useId();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const typed = String(new FormData(event.currentTarget).get("credential") ?? "");
    setBusy(true);
    setError(null);
    const result = await send(kind === "code" ? typed.replace(/\s+/g, "") : typed);
    setBusy(false);
    if (result.ok) onSuccess(result.body);
    else setError(authErrorMessage(result));
  };
  return (
    <form method="post" onSubmit={onSubmit} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={id}>{label}</Label>
        <Input
          id={id}
          name="credential"
          required
          {...(kind === "password"
            ? { type: "password", autoComplete: "current-password" }
            : {
                autoComplete: "one-time-code",
                inputMode: "numeric" as const,
                pattern: "[0-9 ]{6,7}",
                title: "6 digits",
              })}
        />
      </div>
      {error ? (
        <p role="alert" className="text-label text-danger">
          {error}
        </p>
      ) : null}
      <Button type="submit" variant={variant} className="self-end" disabled={busy}>
        {busy ? "Checking…" : submitLabel}
      </Button>
    </form>
  );
}

const codesOf = (body: AuthResult["body"]) =>
  Array.isArray(body["backupCodes"]) ? body["backupCodes"].map(String) : [];

/** Shown once, like every secret: only encrypted copies are stored. */
function BackupCodes({ codes, onDone }: { codes: readonly string[]; onDone: () => void }) {
  const [stored, setStored] = useState(false);
  return (
    <div className="flex flex-col gap-4">
      <Alert tone="warning">
        <AlertDescription className="text-primary">
          Store these backup codes now: they are not shown again. Without your phone, each one signs you in once. Keep
          them somewhere other than that phone.
        </AlertDescription>
      </Alert>
      <div className="flex items-start gap-2 rounded-control border border-strong bg-elevated px-3 py-2">
        <ul aria-label="Backup codes" className="grid flex-1 grid-cols-2 gap-x-4 gap-y-1 font-mono text-code">
          {codes.map((code) => (
            <li key={code}>{code}</li>
          ))}
        </ul>
        <CopyButton value={codes.join("\n")} label="Copy backup codes" />
      </div>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={stored}
          onChange={(event) => setStored(event.target.checked)}
          className="size-4 accent-[var(--accent)]"
        />
        I have stored them somewhere safe
      </label>
      <Button className="self-end" disabled={!stored} onClick={onDone}>
        Done
      </Button>
    </div>
  );
}

/** Password → scan and confirm with a first code → backup codes. */
export function SetUpTwoFactor({ onEnabled, onDone }: { onEnabled?: () => void; onDone: () => void }) {
  const [setup, setSetup] = useState<{ uri: string; codes: string[] } | null>(null);
  const [enabled, setEnabled] = useState(false);

  if (setup === null) {
    return (
      <CredentialForm
        key="password"
        kind="password"
        label="Your password"
        submitLabel="Continue"
        send={(password) => authPost("/two-factor/enable", { password })}
        onSuccess={(body) => setSetup({ uri: String(body["totpURI"] ?? ""), codes: codesOf(body) })}
      />
    );
  }
  if (enabled) return <BackupCodes codes={setup.codes} onDone={onDone} />;

  const secret = new URL(setup.uri).searchParams.get("secret") ?? "";
  return (
    <div className="flex flex-col gap-4">
      <p>Scan this with an authenticator app, such as Google Authenticator, 1Password or Aegis.</p>
      <QrCode value={setup.uri} label="QR code for your authenticator app" className="self-center" />
      <details>
        <summary className="w-fit cursor-pointer text-label text-secondary">I cannot scan it</summary>
        <p className="mt-2 text-secondary">Add an account in the app by hand, with this key (time-based):</p>
        <p className="mt-1 flex items-center gap-1">
          <code className="font-mono text-code break-all">{secret}</code>
          <CopyButton value={secret} label="Copy setup key" />
        </p>
      </details>
      <CredentialForm
        key="code"
        kind="code"
        label="Code the app shows"
        submitLabel="Turn on"
        send={(code) => authPost("/two-factor/verify-totp", { code })}
        onSuccess={() => {
          setEnabled(true);
          onEnabled?.();
        }}
      />
    </div>
  );
}

function ActionDialog({
  open,
  onOpenChange,
  title,
  description,
  closable = true,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: ReactNode;
  closable?: boolean;
  children: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => (next || closable ? onOpenChange(next) : undefined)}>
      <DialogContent closable={closable}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

export function TurnOnTwoFactor({ onChanged }: { onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [codesShown, setCodesShown] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Turn on two-factor</Button>
      <ActionDialog
        open={open}
        onOpenChange={setOpen}
        title="Turn on two-factor authentication"
        description="Signing in then needs your password and a code from your phone. A stolen password alone is then not enough."
        closable={!codesShown}
      >
        <SetUpTwoFactor
          onEnabled={() => setCodesShown(true)}
          onDone={() => {
            setOpen(false);
            setCodesShown(false);
            onChanged();
          }}
        />
      </ActionDialog>
    </>
  );
}

export function NewBackupCodes() {
  const [open, setOpen] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        New backup codes
      </Button>
      <ActionDialog
        open={open}
        onOpenChange={setOpen}
        title="Make new backup codes"
        description="The old ones stop working at once."
        closable={codes === null}
      >
        {codes === null ? (
          <CredentialForm
            kind="password"
            label="Your password"
            submitLabel="Make new codes"
            send={(password) => authPost("/two-factor/generate-backup-codes", { password })}
            onSuccess={(body) => setCodes(codesOf(body))}
          />
        ) : (
          <BackupCodes
            codes={codes}
            onDone={() => {
              setOpen(false);
              setCodes(null);
            }}
          />
        )}
      </ActionDialog>
    </>
  );
}

export function TurnOffTwoFactor({ requiredBy, onChanged }: { requiredBy: string | null; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" onClick={() => setOpen(true)}>
        Turn off
      </Button>
      <ActionDialog
        open={open}
        onOpenChange={setOpen}
        title="Turn off two-factor authentication?"
        description={
          requiredBy === null
            ? "Your password alone will then be enough to sign in."
            : `${requiredBy} requires it: you cannot open it again until you turn it back on.`
        }
      >
        <CredentialForm
          kind="password"
          label="Your password"
          submitLabel="Turn off two-factor"
          variant="danger"
          send={(password) => authPost("/two-factor/disable", { password })}
          onSuccess={() => {
            setOpen(false);
            onChanged();
          }}
        />
      </ActionDialog>
    </>
  );
}
