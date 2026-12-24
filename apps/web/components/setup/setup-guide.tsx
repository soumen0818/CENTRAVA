"use client";

import { AddressDisplay, Button, ErrorState, Skeleton } from "@centrava/ui/react";
import { Check } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { shellPath } from "../../lib/navigation";
import { currentStep, type SetupStep } from "../../lib/setup-progress";
import { useShell } from "../shell/shell-context";
import { CustomerStep } from "./customer-step";
import { DepositStatus, PaymentInstructions } from "./deposit-step";
import { DestinationStep } from "./destination-step";
import { useFirstDeposit, useSetup } from "./use-setup";

const ORDER: readonly SetupStep[] = ["destination", "customer", "deposit"];

function Step({
  number,
  title,
  state,
  children,
}: {
  number: number;
  title: string;
  state: "done" | "current" | "next";
  children?: ReactNode;
}) {
  return (
    <li
      aria-current={state === "current" ? "step" : undefined}
      className="flex gap-4 rounded-card border border-subtle bg-surface p-5"
    >
      <span
        aria-hidden="true"
        className={`flex size-7 shrink-0 items-center justify-center rounded-full text-label font-semibold ${
          state === "done" ? "bg-success-tint text-success" : "bg-elevated text-secondary"
        }`}
      >
        {state === "done" ? <Check className="size-4" /> : number}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <h2 className={`text-section ${state === "next" ? "text-secondary" : ""}`}>
          {title}
          {state === "done" ? <span className="sr-only"> (done)</span> : null}
        </h2>
        {children}
      </div>
    </li>
  );
}

/** From an empty organization to the first credited deposit (ux §3.1). */
export function SetupGuide() {
  const { organization, environment, permissions } = useShell();
  const { query, refresh } = useSetup();
  const setup = query.data;
  const deposit = useFirstDeposit(setup, { live: true });

  if (query.isPending) return <Skeleton className="h-64 w-full" />;
  if (setup === undefined) {
    return (
      <ErrorState message={query.error?.message ?? "Your setup could not be read."} onRetry={() => void refresh()} />
    );
  }

  const step = currentStep(setup);
  const finished = deposit.data?.status === "credited";
  const stateOf = (name: SetupStep) => {
    if (name === "deposit" && finished) return "done";
    if (name === step) return "current";
    return ORDER.indexOf(name) < ORDER.indexOf(step) ? "done" : "next";
  };
  const mayDo = (needed: readonly string[], form: ReactNode) =>
    needed.every((permission) => permissions.has(permission)) ? (
      form
    ) : (
      <p className="text-secondary">Your role cannot do this step. Ask an owner, admin or developer.</p>
    );
  const link = (path: string) => shellPath(organization.slug, environment, path);

  return (
    <ol className="flex flex-col gap-4">
      <Step number={1} title="Add the vault that receives your deposits" state={stateOf("destination")}>
        {step === "destination" ? (
          mayDo(["destinations:write"], <DestinationStep destination={setup.destination} onChange={refresh} />)
        ) : setup.destination ? (
          <p className="text-secondary">
            {setup.destination.label} (<AddressDisplay address={setup.destination.address} />) accepts{" "}
            {setup.destination.allowed_assets.map((asset) => asset.symbol).join(", ")}.
          </p>
        ) : null}
      </Step>
      <Step number={2} title="Create your first customer" state={stateOf("customer")}>
        {step === "customer" && setup.destination ? (
          mayDo(
            ["customers:write", "deposit_addresses:write"],
            <CustomerStep destination={setup.destination} customer={setup.customer} onChange={refresh} />,
          )
        ) : setup.address ? (
          <p className="text-secondary">
            Customer <span className="font-mono">{setup.customer?.external_ref}</span> has their own deposit address.
          </p>
        ) : (
          <p className="text-secondary">They get their own address, so every payment to it is theirs.</p>
        )}
      </Step>
      <Step number={3} title="Receive the first deposit" state={stateOf("deposit")}>
        {step === "deposit" && setup.destination && setup.address ? (
          <>
            {deposit.data ? null : <PaymentInstructions destination={setup.destination} address={setup.address} />}
            {deposit.isError ? (
              <ErrorState message={deposit.error.message} onRetry={() => void deposit.refetch()} />
            ) : (
              <DepositStatus deposit={deposit.data ?? null} customerRef={setup.customer?.external_ref ?? ""} />
            )}
            {finished ? (
              <div className="flex flex-col gap-2">
                <p>
                  Setup is complete. Next, connect your own system: create an API key, then add a webhook so it hears
                  about every deposit.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button asChild size="sm">
                    <Link href={link("developers/quick-start")}>Open the quick start</Link>
                  </Button>
                  <Button asChild size="sm" variant="secondary">
                    <Link href={link("overview")}>Go to overview</Link>
                  </Button>
                </div>
              </div>
            ) : null}
          </>
        ) : (
          <p className="text-secondary">Send a test payment and watch it being credited.</p>
        )}
      </Step>
    </ol>
  );
}
