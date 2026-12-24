import { redirect } from "next/navigation";
import { isEnvironment, shellPath } from "../../../../lib/navigation";

export default async function EnvironmentHome({ params }: { params: Promise<{ org: string; env: string }> }) {
  const { org, env } = await params;
  redirect(isEnvironment(env) ? shellPath(org, env) : shellPath(org, "testnet"));
}
