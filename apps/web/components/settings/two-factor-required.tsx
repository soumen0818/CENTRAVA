"use client";

import { Card, CardContent, CardDescription, CardHeader } from "@centrava/ui/react";
import { SetUpTwoFactor } from "./two-factor";

/** Shown instead of the dashboard until the member meets their organization's rule. */
export function TwoFactorRequired({ organization, email }: { organization: string; email: string }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col justify-center px-6 py-10">
      <Card>
        <CardHeader>
          <h1 className="text-section">Turn on two-factor authentication</h1>
          <CardDescription>
            {organization} requires it from every member. You are signed in as{" "}
            <span className="break-all text-primary">{email}</span>. It takes about a minute, with an authenticator app
            on your phone.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <SetUpTwoFactor onDone={() => window.location.reload()} />
        </CardContent>
      </Card>
    </main>
  );
}
