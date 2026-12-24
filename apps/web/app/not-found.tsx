import { EmptyState } from "@centrava/ui/react";
import { SearchX } from "lucide-react";
import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col justify-center px-6">
      <EmptyState
        icon={<SearchX />}
        title="Page not found"
        description="This page does not exist, or it belongs to an organization you are not a member of."
        action={
          <Link href="/" className="text-label text-info underline underline-offset-4 hover:no-underline">
            Go to the dashboard
          </Link>
        }
      />
    </main>
  );
}
