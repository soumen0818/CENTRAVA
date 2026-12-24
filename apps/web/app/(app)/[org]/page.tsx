import { redirect } from "next/navigation";
import { shellPath } from "../../../lib/navigation";

/** `/acme` → testnet overview (every organization has testnet). */
export default async function OrganizationHome({ params }: { params: Promise<{ org: string }> }) {
  const { org } = await params;
  redirect(shellPath(decodeURIComponent(org), "testnet"));
}
