// Auth guard and shell for every dashboard page: `/[org]/[env]/...`.
//   1. a valid session (else sign in),
//   2. membership of the organization named in the URL (else 404: foreign slugs look like unknown ones),
//   3. a known environment, enabled for the organization,
// then the shell with what the member may do there (`/v1/whoami`).
import { toPublicId, type Uuid } from "@centrava/core";
import { Button, EmptyState } from "@centrava/ui/react";
import { Lock } from "lucide-react";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";
import { TwoFactorRequired } from "../../../../components/settings/two-factor-required";
import { AppShell } from "../../../../components/shell/app-shell";
import { ShellProvider } from "../../../../components/shell/shell-context";
import { ApiProblem } from "../../../../lib/api-problem";
import { isEnvironment, shellPath } from "../../../../lib/navigation";
import { getSessionUser, listMemberOrganizations, loadShellAccess, type ShellAccess } from "../../../../lib/server-api";
import { REQUESTED_PATH_HEADER } from "../../../../lib/session-cookie";

interface Props {
  children: ReactNode;
  params: Promise<{ org: string; env: string }>;
}

/** A state the member can understand and act on, not a failure. */
function Blocked({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col justify-center px-6">
      <EmptyState icon={<Lock />} title={title} description={description} action={action} />
    </main>
  );
}

export default async function ShellLayout({ children, params }: Props) {
  const { org: slug, env } = await params;
  if (!isEnvironment(env)) notFound();

  const user = await getSessionUser();
  if (user === null) {
    const requested = (await headers()).get(REQUESTED_PATH_HEADER) ?? shellPath(slug, env);
    redirect(`/sign-in?next=${encodeURIComponent(requested)}`);
  }

  const organizations = (await listMemberOrganizations()).map((o) => ({
    id: toPublicId("org", o.id as Uuid),
    slug: o.slug,
    name: o.name,
  }));
  const organization = organizations.find((o) => o.slug === slug);
  if (organization === undefined) notFound();

  let access: ShellAccess;
  try {
    access = await loadShellAccess(organization.id, env);
  } catch (error) {
    if (!(error instanceof ApiProblem)) throw error;
    if (error.code === "environment_disabled") {
      return (
        <Blocked
          title="Mainnet is not enabled"
          description={`${organization.name} works on testnet only.`}
          action={
            <Button asChild variant="secondary">
              <Link href={shellPath(slug, "testnet")}>Go to testnet</Link>
            </Button>
          }
        />
      );
    }
    if (error.code === "two_factor_required") {
      return <TwoFactorRequired organization={organization.name} email={user.email} />;
    }
    if (error.code === "no_active_organization" || error.status === 404) notFound();
    throw error;
  }

  // The dashboard signs in with a cookie, which always belongs to a person.
  const { actor } = access.context;
  if (actor.type !== "user") throw new Error("a dashboard session answered as an API key");

  return (
    <ShellProvider
      organization={organization}
      organizations={organizations}
      environment={env}
      mainnetEnabled={access.organization.mainnet_enabled}
      permissions={access.context.permissions}
      memberRole={actor.role}
      user={{ email: user.email, name: user.name }}
    >
      <AppShell>{children}</AppShell>
    </ShellProvider>
  );
}
