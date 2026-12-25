// `/dashboard`: the first organization's testnet overview, or creating one when the user has none yet.
import { redirect } from "next/navigation";
import { shellPath } from "../../lib/navigation";
import { getSessionUser, listMemberOrganizations } from "../../lib/server-api";

export default async function DashboardPage() {
  const user = await getSessionUser();
  if (user === null) redirect("/sign-in");
  const [first] = await listMemberOrganizations();
  redirect(first ? shellPath(first.slug, "testnet") : "/onboarding/organization");
}
