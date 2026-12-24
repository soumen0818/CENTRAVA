"use client";

import { ErrorState } from "@centrava/ui/react";

/** Anything the API or a page could not handle: say so, offer a retry, keep the digest for support. */
export default function DashboardError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col justify-center px-6">
      <ErrorState
        title="Something went wrong"
        message="The dashboard could not load this page. The API may be unavailable; try again in a moment."
        requestId={error.digest ?? null}
        onRetry={reset}
      />
    </main>
  );
}
