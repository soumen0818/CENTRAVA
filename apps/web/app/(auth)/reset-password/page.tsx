import type { Metadata } from "next";
import { AuthHeading, AuthLink } from "../auth-parts";
import { ResetPasswordForm } from "./reset-password-form";

export const metadata: Metadata = { title: "Choose a new password · Centrava" };

interface Props {
  searchParams: Promise<{ token?: string | string[]; error?: string | string[] }>;
}

/** The emailed link is checked by the API, which redirects here with a `token`, or an `error`. */
export default async function ResetPasswordPage({ searchParams }: Props) {
  const { token, error } = await searchParams;
  if (typeof token !== "string" || token === "" || error !== undefined) {
    return (
      <AuthHeading title="This link no longer works">
        It has expired or was already used. <AuthLink href="/forgot-password">Ask for a new one</AuthLink>
      </AuthHeading>
    );
  }
  return (
    <>
      <AuthHeading title="Choose a new password">Every session of your account will be signed out.</AuthHeading>
      <ResetPasswordForm token={token} />
    </>
  );
}
