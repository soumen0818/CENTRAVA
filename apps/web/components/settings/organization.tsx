"use client";

import { getOrganization, type Organization, updateOrganization } from "@centrava/sdk/api";
import { Badge, Button, CopyButton, Input, Label, Skeleton, TimeDisplay } from "@centrava/ui/react";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { unwrap } from "../../lib/api-problem";
import { useSensitiveAction } from "../auth/sensitive-action";
import { RecordLink, Section, usePath } from "../operations/movement-parts";
import { Facts, PageHeader, QueryError } from "../operations/page-parts";
import { useApiQuery, useRefresh } from "../operations/queries";
import { useShell } from "../shell/shell-context";

export function useOrganization() {
  const { client } = useShell();
  return useApiQuery(["organization"], () => unwrap(getOrganization({ client })));
}

function NameForm({ organization }: { organization: Organization }) {
  const { client } = useShell();
  const refresh = useRefresh();
  const router = useRouter();
  const [saved, setSaved] = useState(false);
  const { submit, busy, problem } = useSensitiveAction(
    (name: string) => unwrap(updateOrganization({ client, body: { name } })),
    () => {
      setSaved(true);
      void refresh("organization");
      router.refresh(); // The sidebar's name comes from the server.
    },
  );
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaved(false);
    submit(String(new FormData(event.currentTarget).get("name") ?? "").trim());
  };
  return (
    <form method="post" onSubmit={onSubmit} className="flex max-w-md flex-col gap-3">
      {problem}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="organization-name">Name</Label>
        <Input
          id="organization-name"
          name="name"
          required
          pattern=".*\S.*"
          title="Enter a name"
          maxLength={100}
          defaultValue={organization.name}
          onChange={() => setSaved(false)}
          autoComplete="organization"
        />
      </div>
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={busy}>
          {busy ? "Saving…" : "Save name"}
        </Button>
        <span role="status" className="text-label text-success">
          {saved ? "Saved" : ""}
        </span>
      </div>
    </form>
  );
}

export function OrganizationPage() {
  const { permissions } = useShell();
  const path = usePath();
  const query = useOrganization();
  const organization = query.data;
  const canWrite = permissions.has("org:write");
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Organization" description="These settings apply to testnet and mainnet alike." />
      {organization ? (
        <>
          {canWrite ? (
            <Section title="Name">
              <NameForm organization={organization} />
            </Section>
          ) : null}
          <Section title="Details">
            <Facts
              items={[
                ...(canWrite ? [] : [["Name", organization.name] as const]),
                [
                  "ID",
                  <span key="id" className="inline-flex items-center gap-1 font-mono text-code break-all">
                    {organization.id}
                    <CopyButton value={organization.id} label="Copy organization ID" />
                  </span>,
                ],
                [
                  "Name in URLs",
                  <span key="slug">
                    <span className="font-mono text-code">{organization.slug}</span>
                    <span className="block text-caption text-secondary">Cannot be changed: shared links use it.</span>
                  </span>,
                ],
                [
                  "Mainnet",
                  organization.mainnet_enabled ? (
                    <Badge key="m" tone="success">
                      Enabled
                    </Badge>
                  ) : (
                    <span key="m">Not enabled. Centrava works on testnet only for now.</span>
                  ),
                ],
                [
                  "Two-factor authentication",
                  <span key="2fa">
                    {organization.require_two_factor ? "Required for every member. " : "Each member decides. "}
                    <RecordLink href={path("settings/security")}>Security settings</RecordLink>
                  </span>,
                ],
                ["Created", <TimeDisplay key="c" at={organization.created_at} format="full" />],
              ]}
            />
            {canWrite ? null : (
              <p className="text-secondary">Only owners and admins can change the organization's settings.</p>
            )}
          </Section>
        </>
      ) : query.isPending ? (
        <Skeleton className="h-48 w-full" />
      ) : (
        <QueryError error={query.error as Error} onRetry={() => void query.refetch()} />
      )}
    </div>
  );
}
