"use client";

import { listDeposits } from "@centrava/sdk/api";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@centrava/ui/react";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { unwrap } from "../../lib/api-problem";
import { shellPath } from "../../lib/navigation";
import { currentStep } from "../../lib/setup-progress";
import { useShell } from "../shell/shell-context";
import { useSetup } from "./use-setup";

const DONE = { destination: 0, customer: 1, deposit: 2 } as const;

/** On the overview until the first deposit is credited, to any vault: adding another starts nothing over. */
export function SetupCard() {
  const { client, organization, environment } = useShell();
  const { query } = useSetup();
  const credited = useQuery({
    queryKey: ["any-credited-deposit", organization.id, environment],
    queryFn: async () =>
      (await unwrap(listDeposits({ client, query: { status: "credited", limit: "1" } }))).data.length > 0,
    // Asked again on every visit: the setup guide may have just finished.
    staleTime: 0,
  });
  // Nothing to show until it is known that something is left to do. The guide itself shows errors.
  if (query.data === undefined || !credited.isFetchedAfterMount || credited.data !== false) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Finish setting up {organization.name}</CardTitle>
        <CardDescription>{DONE[currentStep(query.data)]} of 3 steps done</CardDescription>
      </CardHeader>
      <CardContent>
        <Button asChild className="self-start">
          <Link href={shellPath(organization.slug, environment, "onboarding")}>Continue setup</Link>
        </Button>
      </CardContent>
    </Card>
  );
}
