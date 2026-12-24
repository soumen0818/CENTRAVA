import type { ReactNode } from "react";
import { EnvironmentBanner } from "../../components/shell/environment-banner";

/** Signed in, but not inside an organization yet. */
export default function OnboardingLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <EnvironmentBanner environment="testnet" />
      <main className="mx-auto flex min-h-[80dvh] max-w-md flex-col justify-center gap-6 px-6 py-12">{children}</main>
    </>
  );
}
