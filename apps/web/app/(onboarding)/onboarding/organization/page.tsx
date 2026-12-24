import { toPublicId, type Uuid } from "@centrava/core";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser, listReceivedInvitations } from "../../../../lib/server-api";
import { CreateOrganizationForm } from "./create-organization-form";

export const metadata: Metadata = { title: "Create an organization · Centrava" };

export default async function CreateOrganizationPage() {
  if ((await getSessionUser()) === null) redirect("/sign-in?next=%2Fonboarding%2Forganization");
  const invitations = await listReceivedInvitations();
  return (
    <>
      {invitations.length > 0 ? (
        <section aria-labelledby="invitations" className="flex flex-col gap-2 rounded-card border border-subtle p-4">
          <h2 id="invitations" className="text-section">
            You are invited
          </h2>
          <ul className="flex flex-col gap-1">
            {invitations.map((invitation) => (
              <li key={invitation.id}>
                <Link
                  className="text-info underline underline-offset-4 hover:no-underline"
                  href={`/invitations/${toPublicId("inv", invitation.id as Uuid)}`}
                >
                  Join {invitation.organizationName} as {invitation.role}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <div className="flex flex-col gap-1">
        <h1 className="text-title">Create your organization</h1>
        <p className="text-secondary">
          Your team, customers and deposits live in it. It starts on testnet, where nothing has real value.
        </p>
      </div>
      <CreateOrganizationForm />
    </>
  );
}
