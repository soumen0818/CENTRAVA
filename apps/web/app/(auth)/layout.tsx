import type { Metadata } from "next";
import type { ReactNode } from "react";
import { AuthFrame } from "../../components/shell/auth-frame";

// Reset links carry a one-time token in the URL: never send it to another site as a referrer.
export const metadata: Metadata = { referrer: "no-referrer" };

/** Sign-in, sign-up and password pages: a form beside what the product does. */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return <AuthFrame>{children}</AuthFrame>;
}
