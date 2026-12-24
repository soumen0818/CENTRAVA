import type { Metadata } from "next";
import type { ReactNode } from "react";
import { EnvironmentBanner } from "../../components/shell/environment-banner";

// Reset links carry a one-time token in the URL: never send it to another site as a referrer.
export const metadata: Metadata = { referrer: "no-referrer" };

/** Sign-in, sign-up and password pages: one narrow column under the testnet banner. */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <EnvironmentBanner environment="testnet" />
      <main className="mx-auto flex min-h-[80dvh] max-w-sm flex-col justify-center gap-6 px-6 py-12">{children}</main>
    </>
  );
}
