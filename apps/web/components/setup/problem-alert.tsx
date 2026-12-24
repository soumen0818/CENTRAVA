import { Alert, AlertDescription } from "@centrava/ui/react";
import { ApiProblem } from "../../lib/api-problem";

/** Why an action failed, with the request ID to quote to support. */
export function ProblemAlert({ error }: { error: Error | null }) {
  if (error === null) return null;
  const known = error instanceof ApiProblem;
  return (
    <Alert tone="danger" role="alert">
      <AlertDescription className="text-primary">
        {known ? error.message : "Centrava could not be reached. Check your connection and try again."}
        {known && error.requestId ? (
          <span className="block font-mono text-caption text-secondary">Request {error.requestId}</span>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
