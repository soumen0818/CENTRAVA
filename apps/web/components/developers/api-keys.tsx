"use client";

import { type ApiKey, createApiKey, listApiKeys, revokeApiKey } from "@centrava/sdk/api";
import {
  Button,
  ConfirmActionDialog,
  type DataColumn,
  Input,
  Label,
  PermissionGate,
  Select,
  StatusBadge,
  TimeDisplay,
} from "@centrava/ui/react";
import { useSearchParams } from "next/navigation";
import { type FormEvent, useState } from "react";
import { unwrap } from "../../lib/api-problem";
import {
  KEY_PERMISSIONS,
  KEY_PRESETS,
  type KeyPermission,
  type PresetName,
  presetLabel,
} from "../../lib/developer-options";
import { readCursor } from "../../lib/list-filters";
import { ListView, PageHeader } from "../operations/page-parts";
import { useApiQuery, useRefresh } from "../operations/queries";
import { useShell } from "../shell/shell-context";
import { SecretDialog } from "./secret-dialog";

const CANNOT_WRITE = "Your role cannot manage API keys. Ask an owner, admin or developer.";
const DAY_MS = 86_400_000;

interface NewKey {
  readonly name: string;
  readonly permissions: KeyPermission[];
  readonly expires_at?: string;
}

const CHECKBOX = "mt-0.5 size-4 shrink-0 accent-[var(--accent)]";

function KeyForm({ submit, busy }: { submit: (key: NewKey) => void; busy: boolean }) {
  const { permissions: mine } = useShell();
  const [access, setAccess] = useState<PresetName | "custom">("deposit_integration");
  const [invalid, setInvalid] = useState<string | null>(null);
  // The API refuses permissions the member does not hold.
  const grantable = (permissions: readonly KeyPermission[]) => permissions.filter((p) => mine.has(p));
  const all = Object.keys(KEY_PERMISSIONS) as KeyPermission[];
  const limited = grantable(all).length < all.length;

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const chosen = form.getAll("permission").map(String);
    const permissions =
      access === "custom" ? all.filter((p) => chosen.includes(p)) : grantable(KEY_PRESETS[access].permissions);
    setInvalid(permissions.length === 0 ? "Choose at least one permission." : null);
    if (permissions.length === 0) return;
    const days = Number(form.get("expires"));
    submit({
      name: String(form.get("name") ?? "").trim(),
      permissions,
      ...(days > 0 ? { expires_at: new Date(Date.now() + days * DAY_MS).toISOString() } : {}),
    });
  };

  return (
    <form method="post" onSubmit={onSubmit} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="key-name">Name</Label>
        <Input id="key-name" name="name" required maxLength={100} placeholder="Backend" autoComplete="off" />
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1.5 text-label font-medium">What it may do</legend>
        {[
          ...Object.entries(KEY_PRESETS).map(([value, preset]) => [value, preset.label, preset.description] as const),
          ["custom", "Custom", "Choose each permission."] as const,
        ].map(([value, label, description]) => (
          <label key={value} className="flex items-start gap-2">
            <input
              type="radio"
              name="access"
              value={value}
              checked={access === value}
              onChange={() => setAccess(value as PresetName | "custom")}
              className={CHECKBOX}
            />
            <span>
              {label} <span className="block text-caption text-secondary">{description}</span>
            </span>
          </label>
        ))}
        {limited && access !== "custom" ? (
          <p className="text-caption text-secondary">Permissions your own role does not have are left out.</p>
        ) : null}
      </fieldset>
      {access === "custom" ? (
        <fieldset className="flex max-h-56 flex-col gap-2 overflow-y-auto rounded-control border border-subtle p-3">
          <legend className="sr-only">Permissions</legend>
          {grantable(all).map((permission) => (
            <label key={permission} className="flex items-start gap-2">
              <input
                type="checkbox"
                name="permission"
                value={permission}
                defaultChecked={permission === "org:read"}
                className={CHECKBOX}
              />
              <span>
                <span className="font-mono text-code">{permission}</span>
                <span className="block text-caption text-secondary">{KEY_PERMISSIONS[permission]}</span>
              </span>
            </label>
          ))}
        </fieldset>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="key-expires">Stops working</Label>
        <Select id="key-expires" name="expires" defaultValue="0">
          <option value="0">Never, until it is revoked</option>
          <option value="30">In 30 days</option>
          <option value="90">In 90 days</option>
          <option value="365">In 1 year</option>
        </Select>
      </div>
      {invalid ? (
        <p role="alert" className="text-label text-danger">
          {invalid}
        </p>
      ) : null}
      <Button type="submit" className="self-end" disabled={busy}>
        {busy ? "Creating…" : "Create key"}
      </Button>
    </form>
  );
}

export function CreateApiKey({ variant = "primary" }: { variant?: "primary" | "secondary" }) {
  const { client, environment, permissions } = useShell();
  const refresh = useRefresh();
  const [open, setOpen] = useState(false);
  return (
    <>
      <PermissionGate allowed={permissions.has("api_keys:write")} reason={CANNOT_WRITE}>
        <Button variant={variant} onClick={() => setOpen(true)}>
          Create API key
        </Button>
      </PermissionGate>
      <SecretDialog
        open={open}
        onOpenChange={setOpen}
        title={`Create an API key${environment === "testnet" ? " (Testnet)" : ""}`}
        description="Your server sends it with every request. It works only in this environment."
        secretName="API key"
        action={(body: NewKey) => unwrap(createApiKey({ client, body }))}
        onCreated={() => void refresh("api-keys", "quick-start")}
      >
        {({ submit, busy, problem }) => (
          <div className="flex flex-col gap-4">
            {problem}
            <KeyForm submit={submit} busy={busy} />
          </div>
        )}
      </SecretDialog>
    </>
  );
}

function RevokeKey({ apiKey }: { apiKey: ApiKey }) {
  const { client, environment, permissions } = useShell();
  const refresh = useRefresh();
  const [open, setOpen] = useState(false);
  return (
    <>
      <PermissionGate allowed={permissions.has("api_keys:write")} reason={CANNOT_WRITE}>
        <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
          Revoke<span className="sr-only"> {apiKey.name}</span>
        </Button>
      </PermissionGate>
      <ConfirmActionDialog
        open={open}
        onOpenChange={setOpen}
        environment={environment}
        title={`Revoke the API key “${apiKey.name}”?`}
        description="Every request that uses it fails from now on. This cannot be undone."
        confirmLabel="Revoke key"
        confirmationText={apiKey.name}
        onConfirm={async () => {
          await unwrap(revokeApiKey({ client, path: { id: apiKey.id } }));
          await refresh("api-keys", "quick-start");
        }}
      />
    </>
  );
}

const COLUMNS: [DataColumn<ApiKey>, ...DataColumn<ApiKey>[]] = [
  {
    id: "name",
    header: "Name",
    cell: (key) => (
      <>
        <span className="break-words">{key.name}</span>
        <span className="block font-mono text-caption text-secondary">
          {key.prefix}…{key.last4}
        </span>
      </>
    ),
  },
  { id: "status", header: "Status", cell: (key) => <StatusBadge kind="apiKey" status={key.status} /> },
  {
    id: "access",
    header: "May do",
    hideBelow: "md",
    cell: (key) => (
      <details>
        <summary className="w-fit cursor-pointer">
          {presetLabel(key.permissions) ??
            `${key.permissions.length} ${key.permissions.length === 1 ? "permission" : "permissions"}`}
        </summary>
        <ul className="mt-1 font-mono text-caption text-secondary">
          {key.permissions.map((permission) => (
            <li key={permission}>{permission}</li>
          ))}
        </ul>
      </details>
    ),
  },
  {
    id: "used",
    header: "Last used",
    hideBelow: "md",
    cell: (key) => (key.last_used_at ? <TimeDisplay at={key.last_used_at} /> : "Never"),
  },
  {
    id: "expires",
    header: "Expires",
    hideBelow: "lg",
    cell: (key) => (key.expires_at ? <TimeDisplay at={key.expires_at} /> : "Never"),
  },
  { id: "created", header: "Created", hideBelow: "lg", cell: (key) => <TimeDisplay at={key.created_at} /> },
  {
    id: "actions",
    header: "Actions",
    align: "end",
    cell: (key) => (key.status === "active" ? <RevokeKey apiKey={key} /> : null),
  },
];

export function ApiKeysPage() {
  const { client } = useShell();
  const cursor = readCursor(useSearchParams(), "key");
  const query = useApiQuery(
    ["api-keys", cursor],
    () => unwrap(listApiKeys({ client, query: cursor ? { starting_after: cursor } : {} })),
    { keepPrevious: true },
  );
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="API keys"
        description="How your own server signs in to Centrava. Keep keys on the server: never in an app, a web page or a code repository."
        actions={<CreateApiKey />}
      />
      <ListView
        label="API keys"
        query={query}
        columns={COLUMNS}
        empty={{ title: "No API keys yet", description: "Create one to connect your own system." }}
      />
    </div>
  );
}
