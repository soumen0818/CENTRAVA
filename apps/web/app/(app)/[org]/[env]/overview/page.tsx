import type { Metadata } from "next";
import { SetupCard } from "../../../../../components/setup/setup-card";
import { NotBuiltYet } from "../not-built-yet";

export const metadata: Metadata = { title: "Overview · Centrava" };

export default async function OverviewPage({ params }: { params: Promise<{ env: string }> }) {
  const { env } = await params;
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-title">Overview</h1>
      {env === "testnet" ? <SetupCard /> : null}
      <NotBuiltYet />
    </div>
  );
}
