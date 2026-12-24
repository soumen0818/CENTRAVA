"use client";

import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@centrava/ui/react";
import Link from "next/link";
import { shellPath } from "../../lib/navigation";
import { currentStep } from "../../lib/setup-progress";
import { useShell } from "../shell/shell-context";
import { useFirstDeposit, useSetup } from "./use-setup";

const DONE = { destination: 0, customer: 1, deposit: 2 } as const;

/** On the overview until the first deposit is credited. */
export function SetupCard() {
  const { organization, environment } = useShell();
  const { query } = useSetup();
  const deposit = useFirstDeposit(query.data, { live: false });
  // Nothing to show until it is known that something is left to do. The guide itself shows errors.
  if (query.data === undefined || (query.data.address !== null && !deposit.isSuccess)) return null;
  if (deposit.data?.status === "credited") return null;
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
