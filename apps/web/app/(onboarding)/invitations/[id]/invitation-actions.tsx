"use client";

import { Alert, AlertDescription, Button } from "@centrava/ui/react";
import { useState } from "react";
import { authErrorMessage, authPost } from "../../../../lib/auth-client";
import { shellPath } from "../../../../lib/navigation";

interface Props {
  readonly invitationId: string;
  readonly organizationSlug: string;
}

export function InvitationActions({ invitationId, organizationSlug }: Props) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const answer = async (path: string, target: string) => {
    setBusy(true);
    setError(null);
    const result = await authPost(path, { invitationId });
    if (result.ok) return window.location.assign(target);
    setBusy(false);
    setError(authErrorMessage(result));
  };

  return (
    <div className="flex flex-col gap-4">
      {error ? (
        <Alert tone="danger" role="alert">
          <AlertDescription className="text-primary">{error}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex gap-3">
        <Button
          disabled={busy}
          onClick={() => void answer("/organization/accept-invitation", shellPath(organizationSlug, "testnet"))}
        >
          Join organization
        </Button>
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => void answer("/organization/reject-invitation", "/dashboard")}
        >
          Decline
        </Button>
      </div>
    </div>
  );
}
