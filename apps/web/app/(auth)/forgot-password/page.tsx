import type { Metadata } from "next";
import { AuthHeading, AuthLink } from "../auth-parts";
import { ForgotPasswordForm } from "./forgot-password-form";

export const metadata: Metadata = { title: "Reset your password · Centrava" };

export default function ForgotPasswordPage() {
  return (
    <>
      <AuthHeading title="Reset your password">
        We will email you a link. <AuthLink href="/sign-in">Back to sign in</AuthLink>
      </AuthHeading>
      <ForgotPasswordForm />
    </>
  );
}
