import { EmptyState, Logo } from "@centrava/ui/react";
import { SearchX } from "lucide-react";
import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col justify-center gap-6 px-6">
      <Logo className="self-center text-[1.25rem]" />
      <EmptyState
        icon={<SearchX />}
        title="Page not found"
        description="This page does not exist, or it belongs to an organization you are not a member of."
        action={
          <Link href="/dashboard" className="text-label text-info underline underline-offset-4 hover:no-underline">
            Go to the dashboard
          </Link>
        }
      />
    </main>
  );
}
