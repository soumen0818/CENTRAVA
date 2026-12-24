import { Alert, AlertDescription } from "@centrava/ui/react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { withNext } from "../../../lib/auth-client";
import { safeNextPath } from "../../../lib/navigation";
import { getSessionUser } from "../../../lib/server-api";
import { AuthHeading, AuthLink } from "../auth-parts";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Sign in · Centrava" };

type Query = Record<"next" | "verified" | "reset" | "error", string | string[] | undefined>;

/** What brought the person here. A failed verification link arrives with `error` as well. */
function noticeFor(query: Query): { tone: "success" | "warning"; text: string } | null {
  if (query.error !== undefined) {
    return {
      tone: "warning",
      text: "This verification link has expired or was already used. Sign in, and we will send a new one if you need it.",
    };
  }
  if (query.verified !== undefined)
    return { tone: "success", text: "Your email address is verified. Sign in to continue." };
  if (query.reset !== undefined) {
    return { tone: "success", text: "Your password is changed, and every session was signed out. Sign in again." };
  }
  return null;
}

export default async function SignInPage({ searchParams }: { searchParams: Promise<Query> }) {
  const query = await searchParams;
  const target = safeNextPath(typeof query.next === "string" ? query.next : null);
  // Already signed in (a valid session, not just a cookie): carry on.
  if (await getSessionUser().catch(() => null)) redirect(target);
  const notice = noticeFor(query);
  return (
    <>
      <AuthHeading title="Sign in to Centrava">
        New here? <AuthLink href={withNext("/sign-up", target)}>Create an account</AuthLink>
      </AuthHeading>
      {notice ? (
        <Alert tone={notice.tone}>
          <AlertDescription className="text-primary">{notice.text}</AlertDescription>
        </Alert>
      ) : null}
      <SignInForm next={target} />
    </>
  );
}
