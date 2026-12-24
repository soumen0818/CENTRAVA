import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { safeNextPath } from "../../../lib/navigation";
import { getSessionUser } from "../../../lib/server-api";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Sign in · Centrava" };

interface Props {
  searchParams: Promise<{ next?: string | string[] }>;
}

export default async function SignInPage({ searchParams }: Props) {
  const { next } = await searchParams;
  const target = safeNextPath(typeof next === "string" ? next : null);
  // Already signed in (a valid session, not just a cookie): carry on.
  if (await getSessionUser().catch(() => null)) redirect(target);
  return (
    <>
      <div className="border-b border-subtle bg-warning-tint px-4 py-1.5 text-center text-label text-warning">
        <strong>Testnet</strong>: Centrava is in early development. Nothing here moves real funds.
      </div>
      <main className="mx-auto flex min-h-[80dvh] max-w-sm flex-col justify-center gap-6 px-6 py-12">
        <div className="flex flex-col gap-1">
          <h1 className="text-title">Sign in to Centrava</h1>
          <p className="text-secondary">Use the email address your organization invited.</p>
        </div>
        <SignInForm next={target} />
      </main>
    </>
  );
}
