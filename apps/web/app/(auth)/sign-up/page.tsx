import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { withNext } from "../../../lib/auth-client";
import { safeNextPath } from "../../../lib/navigation";
import { getSessionUser } from "../../../lib/server-api";
import { AuthHeading, AuthLink } from "../auth-parts";
import { SignUpForm } from "./sign-up-form";

export const metadata: Metadata = { title: "Create an account · Centrava" };

export default async function SignUpPage({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  const { next } = await searchParams;
  const target = safeNextPath(typeof next === "string" ? next : null);
  if (await getSessionUser().catch(() => null)) redirect(target);
  return (
    <>
      <AuthHeading title="Create your account">
        Already have one? <AuthLink href={withNext("/sign-in", target)}>Sign in</AuthLink>
      </AuthHeading>
      <SignUpForm next={target} />
    </>
  );
}
