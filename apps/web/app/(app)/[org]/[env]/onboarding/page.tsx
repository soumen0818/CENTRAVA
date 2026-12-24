import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { SetupGuide } from "../../../../../components/setup/setup-guide";
import { shellPath } from "../../../../../lib/navigation";

export const metadata: Metadata = { title: "Set up · Centrava" };

export default async function OnboardingPage({ params }: { params: Promise<{ org: string; env: string }> }) {
  const { org, env } = await params;
  // The guide sends play money: it exists on testnet only.
  if (env !== "testnet") redirect(shellPath(org, "testnet", "onboarding"));
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-title">Set up your first deposit</h1>
        <p className="text-secondary">Three steps on testnet. You can leave and come back at any time.</p>
      </div>
      <SetupGuide />
    </div>
  );
}
