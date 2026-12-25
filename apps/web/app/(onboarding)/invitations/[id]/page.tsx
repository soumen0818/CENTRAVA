// Where the link in an invitation email lands.
import { isPublicId, parsePublicId } from "@centrava/core";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ApiProblem } from "../../../../lib/api-problem";
import { getInvitation, getSessionUser, type InvitationDetails } from "../../../../lib/server-api";
import { InvitationActions } from "./invitation-actions";

export const metadata: Metadata = { title: "Invitation · Centrava" };

export default async function InvitationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isPublicId("inv", id)) notFound();
  const user = await getSessionUser();
  if (user === null) redirect(`/sign-in?next=${encodeURIComponent(`/invitations/${id}`)}`);

  const invitationId = parsePublicId("inv", id);
  let invitation: InvitationDetails;
  try {
    invitation = await getInvitation(invitationId);
  } catch (error) {
    if (!(error instanceof ApiProblem) || error.status >= 500 || error.status === 429) throw error;
    // Never says whether the invitation exists: someone else's looks like an expired one.
    return (
      <div className="flex flex-col gap-2">
        <h1 className="text-title">This invitation cannot be opened</h1>
        <p className="text-secondary">
          It has expired, was cancelled or already used, or was sent to another address. You are signed in as{" "}
          {user.email}. Ask the person who invited you for a new one.
        </p>
        <Link href="/dashboard" className="text-info underline underline-offset-4 hover:no-underline">
          Go to the dashboard
        </Link>
      </div>
    );
  }
  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 className="text-title">Join {invitation.organizationName}</h1>
        <p className="text-secondary">
          {invitation.inviterEmail} invited you as <strong className="text-primary">{invitation.role}</strong>.
        </p>
      </div>
      <InvitationActions invitationId={invitationId} organizationSlug={invitation.organizationSlug} />
    </>
  );
}
