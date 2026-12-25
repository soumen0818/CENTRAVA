import type { ReactNode } from "react";
import { AuthFrame } from "../../components/shell/auth-frame";

/** Signed in, but not inside an organization yet. */
export default function OnboardingLayout({ children }: { children: ReactNode }) {
  return <AuthFrame>{children}</AuthFrame>;
}
