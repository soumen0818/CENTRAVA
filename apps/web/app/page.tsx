// `/`: the first organization's testnet overview, or a note when the user belongs to none yet.
import { EmptyState } from "@centrava/ui/react";
import { Building2 } from "lucide-react";
import { redirect } from "next/navigation";
import { shellPath } from "../lib/navigation";
import { getSessionUser, listMemberOrganizations } from "../lib/server-api";

export default async function HomePage() {
  const user = await getSessionUser();
  if (user === null) redirect("/sign-in");
  const [first] = await listMemberOrganizations();
  if (first) redirect(shellPath(first.slug, "testnet"));
  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col justify-center px-6">
      <EmptyState
        icon={<Building2 />}
        title="You are not in an organization yet"
        description="Ask an owner or admin to invite you, then open the link in the invitation email."
      />
    </main>
  );
}
