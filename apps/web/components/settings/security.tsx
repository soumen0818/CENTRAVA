"use client";

import { updateOrganization } from "@centrava/sdk/api";
import {
  Badge,
  Button,
  ConfirmActionDialog,
  type DataColumn,
  DataTable,
  DataTableSkeleton,
  Input,
  Label,
  PermissionGate,
  Skeleton,
  TimeDisplay,
} from "@centrava/ui/react";
import { type FormEvent, useState } from "react";
import { ApiProblem, unwrap } from "../../lib/api-problem";
import { authErrorMessage, authGet, authPost } from "../../lib/auth-client";
import { describeDevice } from "../../lib/user-agent";
import { NewPasswordField } from "../auth/new-password-field";
import { askToSignInAgain } from "../auth/sensitive-action";
import { SignInAgain } from "../auth/sign-in-again";
import { Section } from "../operations/movement-parts";
import { PageHeader, QueryError } from "../operations/page-parts";
import { useApiQuery, useRefresh } from "../operations/queries";
import { useShell } from "../shell/shell-context";
import { useMembers } from "./members";
import { useOrganization } from "./organization";
import { NewBackupCodes, TurnOffTwoFactor, TurnOnTwoFactor } from "./two-factor";

interface CurrentSession {
  readonly session: { readonly id: string };
  readonly user: { readonly twoFactorEnabled?: boolean | null };
}

interface SessionRow {
  readonly id: string;
  /** Names the session when revoking it. Unsigned, so it cannot be used as a cookie. */
  readonly token: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

function useCurrentSession() {
  return useApiQuery(["session"], () => authGet<CurrentSession>("/get-session"));
}

function YourTwoFactor() {
  const { organization } = useShell();
  const refresh = useRefresh();
  const query = useCurrentSession();
  const required = useOrganization().data?.require_two_factor === true;
  const changed = () => void refresh("session", "sessions", "members");
  if (query.isPending) return <Skeleton className="h-16 w-full" />;
  if (query.data === undefined) return <QueryError error={query.error as Error} onRetry={() => void query.refetch()} />;
  const on = query.data.user.twoFactorEnabled === true;
  return (
    <>
      <p className="flex flex-wrap items-center gap-2">
        <Badge tone={on ? "success" : "warning"}>{on ? "On" : "Off"}</Badge>
        {on
          ? "Signing in needs your password and a code from your authenticator app."
          : "Anyone who learns your password can sign in as you."}
      </p>
      <div className="flex flex-wrap gap-2">
        {on ? (
          <>
            <NewBackupCodes />
            <TurnOffTwoFactor requiredBy={required ? organization.name : null} onChanged={changed} />
          </>
        ) : (
          <TurnOnTwoFactor onChanged={changed} />
        )}
      </div>
    </>
  );
}

function ChangePassword() {
  const refresh = useRefresh();
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState<string | null>(null);
  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const element = event.currentTarget;
    const form = new FormData(element);
    setState("busy");
    setError(null);
    const result = await authPost("/change-password", {
      currentPassword: String(form.get("current") ?? ""),
      newPassword: String(form.get("password") ?? ""),
    });
    if (!result.ok) {
      setState("idle");
      return setError(authErrorMessage(result));
    }
    element.reset();
    setState("done");
    void refresh("session", "sessions");
  };
  return (
    <form method="post" onSubmit={onSubmit} aria-label="Change password" className="flex max-w-md flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="current-password">Current password</Label>
        <Input id="current-password" name="current" type="password" autoComplete="current-password" required />
      </div>
      <NewPasswordField label="New password" />
      {error ? (
        <p role="alert" className="text-label text-danger">
          {error}
        </p>
      ) : null}
      <Button type="submit" variant="secondary" className="self-start" disabled={state === "busy"}>
        {state === "busy" ? "Changing…" : "Change password"}
      </Button>
      <p role="status" className="text-label text-success empty:hidden">
        {state === "done" ? "Your password is changed. Every other browser was signed out." : ""}
      </p>
    </form>
  );
}

function EndSession({ session }: { session: SessionRow }) {
  const refresh = useRefresh();
  const [open, setOpen] = useState(false);
  const device = describeDevice(session.userAgent);
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        Sign out<span className="sr-only"> {device}</span>
      </Button>
      <ConfirmActionDialog
        open={open}
        onOpenChange={setOpen}
        title={`Sign out ${device}?`}
        description="Whoever uses it must sign in again. If you do not recognise it, change your password too."
        confirmLabel="Sign out session"
        onConfirm={async () => {
          const result = await authPost("/revoke-session", { token: session.token });
          if (!result.ok || result.body["status"] !== true) throw new Error(authErrorMessage(result));
          await refresh("sessions");
        }}
      />
    </>
  );
}

function EndOtherSessions() {
  const refresh = useRefresh();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" className="self-start" onClick={() => setOpen(true)}>
        Sign out all others
      </Button>
      <ConfirmActionDialog
        open={open}
        onOpenChange={setOpen}
        title="Sign out every other session?"
        description="Only this browser stays signed in."
        confirmLabel="Sign out all others"
        onConfirm={async () => {
          const result = await authPost("/revoke-other-sessions", {});
          if (!result.ok) throw new Error(authErrorMessage(result));
          await refresh("sessions");
        }}
      />
    </>
  );
}

function Sessions() {
  const refresh = useRefresh();
  const current = useCurrentSession().data?.session.id;
  const [signingIn, setSigningIn] = useState(false);
  const query = useApiQuery(["sessions"], () => authGet<SessionRow[]>("/list-sessions"));

  if (query.isPending) return <DataTableSkeleton label="sessions" rows={2} />;
  if (query.error instanceof ApiProblem && query.error.code === "SESSION_NOT_FRESH") {
    return signingIn ? (
      <div className="max-w-md">
        <SignInAgain
          reason="For safety, this needs a sign-in from the last 10 minutes."
          onDone={() => {
            setSigningIn(false);
            void refresh("session", "sessions");
          }}
        />
      </div>
    ) : (
      <>
        <p className="text-secondary">
          You signed in a while ago. Enter your password again to see where you are signed in.
        </p>
        <Button variant="secondary" className="self-start" onClick={() => setSigningIn(true)}>
          Show my sessions
        </Button>
      </>
    );
  }
  if (query.data === undefined) return <QueryError error={query.error as Error} onRetry={() => void query.refetch()} />;

  const isCurrent = (session: SessionRow) => session.id === current;
  // This browser first, then the newest.
  const rows = [...query.data].sort(
    (a, b) => Number(isCurrent(b)) - Number(isCurrent(a)) || b.createdAt.localeCompare(a.createdAt),
  );
  const columns: [DataColumn<SessionRow>, ...DataColumn<SessionRow>[]] = [
    {
      id: "device",
      header: "Browser",
      cell: (session) => (
        <>
          {describeDevice(session.userAgent)}
          <span className="block font-mono text-caption break-all text-secondary">
            {session.ipAddress || "Unknown address"}
          </span>
        </>
      ),
    },
    { id: "started", header: "Signed in", cell: (session) => <TimeDisplay at={session.createdAt} /> },
    {
      id: "ends",
      header: "Ends if unused",
      hideBelow: "md",
      cell: (session) => <TimeDisplay at={session.expiresAt} />,
    },
    {
      id: "actions",
      header: "Actions",
      align: "end",
      cell: (session) =>
        isCurrent(session) ? <Badge tone="success">This browser</Badge> : <EndSession session={session} />,
    },
  ];
  return (
    <>
      <DataTable label="Sessions" columns={columns} rows={rows} rowKey={(session) => session.id} />
      <p className="text-caption text-secondary">
        Every sign-in has its own line, so one browser can appear more than once. A session ends after 30 days at the
        latest.
      </p>
      {rows.length > 1 ? <EndOtherSessions /> : null}
    </>
  );
}

function RequireTwoFactor() {
  const { client, organization, permissions } = useShell();
  const refresh = useRefresh();
  const [open, setOpen] = useState(false);
  const query = useOrganization();
  const mine = useCurrentSession().data?.user.twoFactorEnabled === true;
  const canWrite = permissions.has("org:write");
  const without = useMembers(canWrite).data?.filter((member) => !member.two_factor_enabled).length;
  if (query.isPending) return <Skeleton className="h-16 w-full" />;
  if (query.data === undefined) return <QueryError error={query.error as Error} onRetry={() => void query.refetch()} />;
  const required = query.data.require_two_factor;
  const people = without === 1 ? "1 member does" : `${without} members do`;
  return (
    <>
      <p className="flex flex-wrap items-center gap-2">
        <Badge tone={required ? "success" : "neutral"}>{required ? "Required" : "Not required"}</Badge>
        {required
          ? "Members without two-factor authentication must turn it on before they can open the organization."
          : "Each member decides for themselves."}
      </p>
      {canWrite && !required && without ? <p className="text-secondary">{people} not have it yet.</p> : null}
      <PermissionGate
        allowed={canWrite && (required || mine)}
        reason={
          canWrite
            ? "Turn on two-factor authentication for your own account first."
            : "Only owners and admins can change this."
        }
      >
        <Button variant="secondary" className="self-start" onClick={() => setOpen(true)}>
          {required ? "Stop requiring it" : "Require it for everyone"}
        </Button>
      </PermissionGate>
      <ConfirmActionDialog
        open={open}
        onOpenChange={setOpen}
        title={
          required
            ? `Stop requiring two-factor authentication in ${organization.name}?`
            : `Require two-factor authentication in ${organization.name}?`
        }
        description={
          required
            ? "Members can then turn it off, and a stolen password may be enough to get in."
            : `${without ? `${people} not have it and will be asked to set it up before going on. ` : ""}API keys keep working.`
        }
        confirmLabel={required ? "Stop requiring" : "Require two-factor"}
        tone={required ? "danger" : "primary"}
        recover={askToSignInAgain}
        onConfirm={async () => {
          await unwrap(updateOrganization({ client, body: { require_two_factor: !required } }));
          await refresh("organization");
        }}
      />
    </>
  );
}

export function SecurityPage() {
  const { organization, user } = useShell();
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Security"
        description={
          <>
            Your own account (<span className="break-all">{user.email}</span>), and the rule for {organization.name}.
          </>
        }
      />
      <Section title="Your two-factor authentication">
        <YourTwoFactor />
      </Section>
      <Section title={`Two-factor authentication in ${organization.name}`}>
        <RequireTwoFactor />
      </Section>
      <Section title="Where you are signed in">
        <Sessions />
      </Section>
      <Section title="Password">
        <ChangePassword />
      </Section>
    </div>
  );
}
