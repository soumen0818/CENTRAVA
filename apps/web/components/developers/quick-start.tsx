"use client";

import { Button, CodeSnippet, DataTableSkeleton } from "@centrava/ui/react";
import Link from "next/link";
import type { ReactNode } from "react";
import {
  CREATE_CUSTOMER_COMMAND,
  connectCommands,
  createAddressCommand,
  isFinished,
  loadQuickStart,
  type QuickStart,
  VERIFY_SAMPLE,
  WHOAMI_COMMAND,
} from "../../lib/quick-start";
import { RecordLink, usePath } from "../operations/movement-parts";
import { PageHeader, QueryError, StaleData } from "../operations/page-parts";
import { useApiQuery } from "../operations/queries";
import { PaymentInstructions } from "../setup/deposit-step";
import { Step } from "../setup/step";
import { useShell } from "../shell/shell-context";
import { CreateApiKey } from "./api-keys";

/** Often enough that a tick follows a command by a few seconds. */
const TICK_POLL_MS = 4_000;

const shell = (title: string, code: string) => (
  <CodeSnippet title={title} samples={[{ id: "shell", label: "Shell", code }]} />
);

interface GuideStep {
  readonly title: string;
  readonly done: boolean;
  readonly body: ReactNode;
}

function Guide({ state, apiUrl }: { state: QuickStart; apiUrl: string | null }) {
  const { environment } = useShell();
  const path = usePath();
  const { keys, setup, credited, webhooks } = state;
  const { destination, customer, address } = setup;
  const onlyDevelopers = <p className="text-secondary">Only owners, admins and developers can do this step.</p>;

  const steps: GuideStep[] = [
    {
      title: "Create an API key",
      done: keys?.active ?? false,
      body:
        keys === null ? (
          onlyDevelopers
        ) : (
          // One place in the tree for both states: the step is ticked while the dialog still shows
          // the new key, and must not take the dialog away.
          <>
            <p className="text-secondary">
              {keys.active ? (
                <>
                  You have one. <RecordLink href={path("developers/api-keys")}>Manage API keys</RecordLink>
                </>
              ) : (
                "Your server uses it to sign in. It is shown once, so have a safe place ready."
              )}
            </p>
            <div>
              <CreateApiKey variant={keys.active ? "secondary" : "primary"} />
            </div>
          </>
        ),
    },
    {
      title: "Make your first request",
      done: keys?.used ?? false,
      body: (
        <>
          <p className="text-secondary">
            Run this in a terminal, then paste your key and press Enter. The key stays hidden and out of your history.
          </p>
          {shell("Connect", connectCommands(apiUrl))}
          {apiUrl === null ? (
            <p className="text-secondary">Replace the address with your installation's API address.</p>
          ) : null}
          <p className="text-secondary">Then ask Centrava who you are. The answer names your organization.</p>
          {shell("Check the key", WHOAMI_COMMAND)}
        </>
      ),
    },
    {
      title: "Create a customer",
      done: customer !== null,
      body: (
        <>
          <p className="text-secondary">
            One of your own users. <code className="font-mono text-code">external_ref</code> is the ID they have in your
            system, not a name or an email address.
          </p>
          {shell("Create a customer", CREATE_CUSTOMER_COMMAND)}
        </>
      ),
    },
    {
      title: "Give them a deposit address",
      done: address !== null,
      body: (
        <>
          {destination === null ? (
            <p>
              First you need a vault to receive the money.{" "}
              <RecordLink href={path("developers/destinations")}>Add a destination</RecordLink>
            </p>
          ) : (
            <p className="text-secondary">
              On <RecordLink href={path(`developers/destinations/${destination.id}`)}>{destination.label}</RecordLink>.
              Every payment to this address belongs to this customer.
            </p>
          )}
          {shell("Create a deposit address", createAddressCommand(customer?.id ?? null, destination?.id ?? null))}
        </>
      ),
    },
    {
      title: "Receive a test deposit",
      done: credited,
      body: credited ? (
        <p className="text-secondary">
          Done. <RecordLink href={path("deposits?status=credited")}>See your deposits</RecordLink>
        </p>
      ) : destination && address && environment === "testnet" ? (
        <PaymentInstructions destination={destination} address={address} />
      ) : (
        <p className="text-secondary">When the customer has an address, the command that pays it appears here.</p>
      ),
    },
    {
      title: "Hear about deposits with a webhook",
      done: webhooks?.delivered ?? false,
      body:
        webhooks === null ? (
          onlyDevelopers
        ) : (
          <>
            <p className="text-secondary">
              {webhooks.delivered
                ? "Your server received a webhook."
                : webhooks.endpoint
                  ? "You have an endpoint. Open it and send a test event: this step is done when your server answers."
                  : "Add your server's address, then send a test event. Your server must be reachable from the internet."}
            </p>
            <div>
              <Button asChild size="sm" variant="secondary">
                <Link href={path("developers/webhooks")}>Open webhooks</Link>
              </Button>
            </div>
          </>
        ),
    },
    {
      title: "Check every signature",
      // Only your own code can know this.
      done: false,
      body: (
        <>
          <p className="text-secondary">
            Anyone can send your server a fake “deposit credited” message. Accept only messages signed with your secret.
            This step cannot be ticked from here: it happens in your code.
          </p>
          <CodeSnippet title="Verify a webhook" samples={[{ id: "node", label: "Node.js", code: VERIFY_SAMPLE }]} />
        </>
      ),
    },
  ];
  const current = steps.findIndex((step) => !step.done);
  return (
    <ol className="flex flex-col gap-4">
      {steps.map((step, index) => (
        <Step
          key={step.title}
          number={index + 1}
          title={step.title}
          state={step.done ? "done" : index === current ? "current" : "next"}
        >
          {step.body}
        </Step>
      ))}
    </ol>
  );
}

/** From an API key to a verified webhook (ux §3.2). Ticks appear by themselves. */
export function QuickStartPage({ apiUrl }: { apiUrl: string | null }) {
  const { client, permissions } = useShell();
  const query = useApiQuery(["quick-start"], () => loadQuickStart(client, permissions), {
    refetchInterval: (current) => (current.state.data && isFinished(current.state.data) ? false : TICK_POLL_MS),
  });
  return (
    <div className="flex max-w-4xl flex-col gap-5">
      <PageHeader
        title="Quick start"
        description="Connect your own system. Each step is ticked when Centrava sees it happen."
      />
      <StaleData />
      {query.data ? (
        <Guide state={query.data} apiUrl={apiUrl} />
      ) : query.isError ? (
        <QueryError error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <DataTableSkeleton label="the quick start" />
      )}
    </div>
  );
}
