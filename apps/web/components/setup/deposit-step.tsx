"use client";

import type { Deposit, DepositAddress, Destination } from "@centrava/sdk/api";
import { AddressDisplay, AmountDisplay, CodeSnippet, HashDisplay, StatusBadge } from "@centrava/ui/react";
import { LoaderCircle } from "lucide-react";
import { testPaymentCommands } from "../../lib/stellar-commands";
import { describeIndexer, useIndexerStatus } from "../shell/indexer-health";
import { canSendTestDeposit, SendTestDepositButton, TestDepositProgress, useTestDeposit } from "./test-deposit";

/** The address, a button that pays it with play money, and how to pay it yourself. */
export function PaymentInstructions({ destination, address }: { destination: Destination; address: DepositAddress }) {
  const sending = useTestDeposit(address);
  // XLM is what a test account is funded with, so prefer it.
  const asset = destination.allowed_assets.find((a) => a.symbol === "XLM") ?? destination.allowed_assets[0];
  if (asset === undefined) return null;
  const button = canSendTestDeposit(destination);
  const commands = (
    <div className="flex flex-col gap-3">
      <p className="text-secondary">
        These commands send 1 {asset.symbol} with the Stellar CLI. The first one creates a throwaway account with play
        money, on your computer. Any wallet that supports W… addresses works too.
      </p>
      <CodeSnippet
        title="Send a test payment"
        samples={[
          {
            id: "shell",
            label: "Shell",
            code: testPaymentCommands({
              network: address.network,
              assetContract: asset.contract_id,
              decimals: asset.decimals,
              to: address.address,
            }),
          },
        ]}
      />
    </div>
  );
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <h3 className="text-label font-medium">Deposit address</h3>
        <div className="break-all">
          <AddressDisplay address={address.address} truncate={false} />
        </div>
        <p className="text-caption text-secondary">{address.instructions.summary}</p>
      </div>
      {button ? (
        <>
          <div className="flex flex-col items-start gap-3">
            <p className="text-secondary">
              Centrava can pay 1 XLM for you, from a new test account. It is a real payment on the test network, with
              play money.
            </p>
            <SendTestDepositButton sending={sending} />
            <TestDepositProgress sending={sending} />
          </div>
          <details className="rounded-card border border-subtle px-4 py-3">
            <summary className="cursor-pointer text-label font-medium">Pay it yourself instead</summary>
            <div className="mt-3">{commands}</div>
          </details>
        </>
      ) : (
        commands
      )}
    </div>
  );
}

/** Updates by itself. A stopped or late indexer is named, so waiting is never a mystery. */
export function DepositStatus({ deposit, customerRef }: { deposit: Deposit | null; customerRef: string }) {
  const indexer = useIndexerStatus();
  if (deposit === null) {
    const status = indexer.data;
    const late = status !== undefined && ["behind", "halted", "paused", "unknown"].includes(status.status);
    return (
      <div role="status" className="flex items-start gap-3 rounded-card border border-subtle bg-surface p-4">
        <LoaderCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0 animate-spin text-info" />
        <div>
          <p className="font-medium">Waiting for the payment</p>
          <p className="text-secondary">
            {late
              ? `${describeIndexer(status).label}. The deposit will show up late, but is not lost.`
              : "It usually shows up within 10 seconds of being confirmed. This page updates by itself."}
          </p>
        </div>
      </div>
    );
  }
  return (
    <div role="status" className="flex flex-col gap-3 rounded-card border border-subtle bg-surface p-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-section">
          <AmountDisplay raw={deposit.amount} decimals={deposit.asset.decimals} asset={deposit.asset.symbol} />
        </span>
        <StatusBadge kind="deposit" status={deposit.status} />
      </div>
      <ol className="flex flex-col gap-1 text-secondary">
        <li>
          Confirmed on the network in ledger {deposit.ledger} (<HashDisplay hash={deposit.transaction_hash} />)
        </li>
        <li>{deposit.customer === null ? "Not matched to a customer" : `Matched to customer ${customerRef}`}</li>
        <li>
          {deposit.status === "credited"
            ? "Added to the customer's balance in the ledger"
            : deposit.status === "unmatched"
              ? "Held in suspense until someone reviews it"
              : "Not added to the ledger"}
        </li>
      </ol>
    </div>
  );
}
