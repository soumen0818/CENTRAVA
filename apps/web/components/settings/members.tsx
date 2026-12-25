"use client";

import {
  cancelInvitation,
  createInvitation,
  type Invitation,
  listInvitations,
  listMembers,
  type Member,
  removeMember,
  updateMember,
} from "@centrava/sdk/api";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  ConfirmActionDialog,
  type DataColumn,
  DataTable,
  DataTableSkeleton,
  Input,
  Label,
  PermissionGate,
  TimeDisplay,
} from "@centrava/ui/react";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { unwrap } from "../../lib/api-problem";
import { assignableRoles, ROLE_INFO, type RoleName } from "../../lib/roles";
import { askToSignInAgain, FormDialog } from "../auth/sensitive-action";
import { RecordLink, usePath } from "../operations/movement-parts";
import { PageHeader, QueryError } from "../operations/page-parts";
import { useApiQuery, useRefresh } from "../operations/queries";
import { useShell } from "../shell/shell-context";

/** Everyone: an organization has at most 100 members, which is one page. */
export function useMembers(enabled = true) {
  const { client } = useShell();
  return useApiQuery(["members"], async () => (await unwrap(listMembers({ client, query: { limit: "100" } }))).data, {
    enabled,
  });
}

function RoleField({ defaultRole }: { defaultRole?: RoleName }) {
  const { memberRole: mine } = useShell();
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1.5 text-label font-medium">Role</legend>
      {assignableRoles(mine).map((role) => (
        <label key={role} className="flex items-start gap-2">
          <input
            type="radio"
            name="role"
            value={role}
            required
            defaultChecked={role === defaultRole}
            className="mt-0.5 size-4 shrink-0 accent-[var(--accent)]"
          />
          <span>
            {ROLE_INFO[role].label}
            <span className="block text-caption text-secondary">{ROLE_INFO[role].description}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function InviteMember({ onInvited }: { onInvited: (email: string) => void }) {
  const { client, organization, permissions } = useShell();
  const refresh = useRefresh();
  const [open, setOpen] = useState(false);
  return (
    <>
      <PermissionGate
        allowed={permissions.has("members:write")}
        reason="Your role cannot invite people. Ask an owner or admin."
      >
        <Button onClick={() => setOpen(true)}>Invite someone</Button>
      </PermissionGate>
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title={`Invite someone to ${organization.name}`}
        description="They get an email with a link that works for 7 days, and join with that same address."
        action={(body: { email: string; role: RoleName }) => unwrap(createInvitation({ client, body }))}
        onSuccess={(invitation) => {
          onInvited(invitation.email);
          void refresh("invitations");
        }}
      >
        {({ submit, busy }) => (
          <form
            method="post"
            onSubmit={(event: FormEvent<HTMLFormElement>) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              submit({ email: String(form.get("email") ?? "").trim(), role: form.get("role") as RoleName });
            }}
            className="flex flex-col gap-4"
          >
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="invite-email">Email</Label>
              <Input id="invite-email" name="email" type="email" required maxLength={254} autoComplete="off" />
            </div>
            <RoleField />
            <Button type="submit" className="self-end" disabled={busy}>
              {busy ? "Inviting…" : "Send invitation"}
            </Button>
          </form>
        )}
      </FormDialog>
    </>
  );
}

function MemberActions({ member, onlyOwner }: { member: Member; onlyOwner: boolean }) {
  const { client, user, memberRole: mine, organization } = useShell();
  const path = usePath();
  const refresh = useRefresh();
  const router = useRouter();
  const [changing, setChanging] = useState(false);
  const [removing, setRemoving] = useState(false);
  const self = member.email === user.email;
  const who = member.name || member.email;

  // The API enforces both rules; this explains them before the click.
  const reason =
    member.role !== "owner"
      ? null
      : mine !== "owner"
        ? "Only owners can change or remove an owner."
        : onlyOwner
          ? "The organization needs at least one owner. Make someone else an owner first."
          : null;
  return (
    <div className="flex flex-wrap justify-end gap-1">
      <PermissionGate allowed={reason === null} reason={reason ?? ""}>
        <Button variant="ghost" size="sm" onClick={() => setChanging(true)}>
          Change role<span className="sr-only"> of {who}</span>
        </Button>
      </PermissionGate>
      <PermissionGate allowed={reason === null} reason={reason ?? ""}>
        <Button variant="ghost" size="sm" onClick={() => setRemoving(true)}>
          {self ? (
            "Leave"
          ) : (
            <>
              Remove<span className="sr-only"> {who}</span>
            </>
          )}
        </Button>
      </PermissionGate>
      <FormDialog
        open={changing}
        onOpenChange={setChanging}
        title={self ? "Change your own role" : `Change the role of ${who}`}
        description={
          self
            ? "You may lose access to this page, and then only someone else can change it back."
            : "It applies to the next thing they do, on testnet and mainnet."
        }
        action={(role: RoleName) => unwrap(updateMember({ client, path: { id: member.id }, body: { role } }))}
        onSuccess={() => {
          void refresh("members");
          if (self) router.refresh(); // What this page may show comes from the server.
        }}
      >
        {({ submit, busy }) => (
          <form
            method="post"
            onSubmit={(event: FormEvent<HTMLFormElement>) => {
              event.preventDefault();
              submit(new FormData(event.currentTarget).get("role") as RoleName);
            }}
            className="flex flex-col gap-4"
          >
            <RoleField defaultRole={member.role} />
            <Button type="submit" className="self-end" disabled={busy}>
              {busy ? "Saving…" : "Save role"}
            </Button>
          </form>
        )}
      </FormDialog>
      <ConfirmActionDialog
        open={removing}
        onOpenChange={setRemoving}
        title={self ? `Leave ${organization.name}?` : `Remove ${who} from ${organization.name}?`}
        description={
          <>
            {self ? "You lose" : "They lose"} access at once, on testnet and mainnet. API keys {self ? "you" : "they"}{" "}
            created keep working: check them in <RecordLink href={path("developers/api-keys")}>API keys</RecordLink>.
          </>
        }
        confirmLabel={self ? "Leave organization" : "Remove member"}
        recover={askToSignInAgain}
        onConfirm={async () => {
          await unwrap(removeMember({ client, path: { id: member.id } }));
          if (self) window.location.assign("/dashboard");
          else await refresh("members");
        }}
      />
    </div>
  );
}

function MembersTable({ members }: { members: readonly Member[] }) {
  const { user, permissions } = useShell();
  const owners = members.filter((member) => member.role === "owner").length;
  const columns: [DataColumn<Member>, ...DataColumn<Member>[]] = [
    {
      id: "person",
      header: "Person",
      cell: (member) => (
        <>
          <span className="break-words">{member.name || member.email}</span>
          {member.email === user.email ? <span className="text-secondary"> (you)</span> : null}
          <span className="block text-caption break-all text-secondary">{member.email}</span>
        </>
      ),
    },
    { id: "role", header: "Role", cell: (member) => ROLE_INFO[member.role].label },
    {
      id: "two-factor",
      header: "Two-factor",
      hideBelow: "md",
      cell: (member) => (
        <Badge tone={member.two_factor_enabled ? "success" : "neutral"}>
          {member.two_factor_enabled ? "On" : "Off"}
        </Badge>
      ),
    },
    { id: "joined", header: "Joined", hideBelow: "lg", cell: (member) => <TimeDisplay at={member.created_at} /> },
  ];
  if (permissions.has("members:write")) {
    columns.push({
      id: "actions",
      header: "Actions",
      align: "end",
      cell: (member) => <MemberActions member={member} onlyOwner={owners === 1} />,
    });
  }
  return <DataTable label="Members" columns={columns} rows={members} rowKey={(member) => member.id} />;
}

function CancelInvitation({ invitation }: { invitation: Invitation }) {
  const { client } = useShell();
  const refresh = useRefresh();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        Cancel<span className="sr-only"> the invitation of {invitation.email}</span>
      </Button>
      <ConfirmActionDialog
        open={open}
        onOpenChange={setOpen}
        title={`Cancel the invitation of ${invitation.email}?`}
        description="The link in the email stops working. You can invite them again."
        confirmLabel="Cancel invitation"
        onConfirm={async () => {
          await unwrap(cancelInvitation({ client, path: { id: invitation.id } }));
          await refresh("invitations", "members");
        }}
      />
    </>
  );
}

function PendingInvitations() {
  const { client, permissions } = useShell();
  // At most 50 can be open at once.
  const query = useApiQuery(
    ["invitations"],
    async () => (await unwrap(listInvitations({ client, query: { status: ["pending"], limit: "100" } }))).data,
  );
  if (query.isPending) return <DataTableSkeleton label="invitations" rows={2} />;
  if (query.data === undefined) return <QueryError error={query.error as Error} onRetry={() => void query.refetch()} />;
  if (query.data.length === 0) return <p className="text-secondary">Nobody is waiting to join.</p>;
  const columns: [DataColumn<Invitation>, ...DataColumn<Invitation>[]] = [
    { id: "email", header: "Email", cell: (invitation) => <span className="break-all">{invitation.email}</span> },
    { id: "role", header: "Role", cell: (invitation) => ROLE_INFO[invitation.role].label },
    { id: "sent", header: "Sent", hideBelow: "md", cell: (invitation) => <TimeDisplay at={invitation.created_at} /> },
    {
      id: "expires",
      header: "Expires",
      hideBelow: "md",
      cell: (invitation) => <TimeDisplay at={invitation.expires_at} />,
    },
  ];
  if (permissions.has("members:write")) {
    columns.push({
      id: "actions",
      header: "Actions",
      align: "end",
      cell: (invitation) => <CancelInvitation invitation={invitation} />,
    });
  }
  return (
    <>
      <DataTable
        label="Pending invitations"
        columns={columns}
        rows={query.data}
        rowKey={(invitation) => invitation.id}
      />
      {permissions.has("members:write") ? (
        <p className="text-caption text-secondary">
          Did the email not arrive? Cancel the invitation and send a new one.
        </p>
      ) : null}
    </>
  );
}

export function MembersPage() {
  const query = useMembers();
  const [invited, setInvited] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Members"
        description="Who can open this organization, and what they may do. Roles apply to testnet and mainnet alike."
        actions={<InviteMember onInvited={setInvited} />}
      />
      {invited ? (
        <Alert tone="success">
          <AlertDescription className="text-primary">
            Invited <strong className="break-all">{invited}</strong>. The link in the email works for 7 days.
          </AlertDescription>
        </Alert>
      ) : null}
      {query.data ? (
        <MembersTable members={query.data} />
      ) : query.isPending ? (
        <DataTableSkeleton label="members" />
      ) : (
        <QueryError error={query.error as Error} onRetry={() => void query.refetch()} />
      )}
      <section aria-labelledby="pending-invitations" className="flex flex-col gap-3">
        <h2 id="pending-invitations" className="text-section">
          Pending invitations
        </h2>
        <PendingInvitations />
      </section>
    </div>
  );
}
