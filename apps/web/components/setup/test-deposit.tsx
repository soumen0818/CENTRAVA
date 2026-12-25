"use client";

import {
  type Deposit,
  type DepositAddress,
  type Destination,
  listDeposits,
  sendTestDeposit,
  type TestDeposit,
} from "@centrava/sdk/api";
import { Button, HashDisplay, PermissionGate } from "@centrava/ui/react";
import { useMutation } from "@tanstack/react-query";
import { CircleAlert, CircleCheck, LoaderCircle, Send } from "lucide-react";
import { useEffect } from "react";
import { unwrap } from "../../lib/api-problem";
import { RecordLink, usePath } from "../operations/movement-parts";
import { useApiQuery, useRefresh } from "../operations/queries";
import { useShell } from "../shell/shell-context";
import { ProblemAlert } from "./problem-alert";
import { DEPOSIT_POLL_MS } from "./use-setup";

const CANNOT_SEND = "Your role cannot send test deposits. Ask an owner, admin, developer or operator.";

/** Friendbot gives out test XLM only, so the button exists where XLM is accepted, and never on mainnet. */
export function canSendTestDeposit(destination: Destination | undefined): boolean {
  return (
    destination !== undefined &&
    destination.network !== "stellar:mainnet" &&
    destination.allowed_assets.some((asset) => asset.symbol === "XLM")
  );
}

export function useTestDeposit(address: DepositAddress) {
  const { client } = useShell();
  return useMutation({
    mutationFn: () => unwrap(sendTestDeposit({ client, path: { id: address.id } })),
  });
}

type Sending = ReturnType<typeof useTestDeposit>;

export function SendTestDepositButton({ sending, size }: { sending: Sending; size?: "sm" }) {
  const { permissions } = useShell();
  return (
    <PermissionGate allowed={permissions.has("deposit_addresses:write")} reason={CANNOT_SEND}>
      <Button
        size={size}
        variant={size === "sm" ? "secondary" : "primary"}
        disabled={sending.isPending}
        onClick={() => sending.mutate()}
      >
        {sending.isPending ? (
          <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
        ) : (
          <Send aria-hidden="true" className="size-4" />
        )}
        {sending.isPending ? "Sending…" : "Send test deposit"}
      </Button>
    </PermissionGate>
  );
}

/** What happens after the button: sending, sent, or why not. Nothing before it is pressed. */
export function TestDepositProgress({ sending }: { sending: Sending }) {
  if (sending.isError) return <ProblemAlert error={sending.error} />;
  return (
    <div role="status" className="empty:hidden">
      {sending.isPending ? (
        <p className="text-secondary">
          Making a test account with free XLM and paying 1 XLM from it. This takes up to 25 seconds.
        </p>
      ) : sending.data ? (
        <p>
          1 XLM is on its way (<HashDisplay hash={sending.data.transaction_hash} />
          ).
        </p>
      ) : null}
    </div>
  );
}

const OUTCOME: Record<Deposit["status"], string> = {
  credited: "1 XLM was credited to this customer.",
  unmatched: "The payment arrived, but is held for review.",
  failed: "The payment arrived, but was not added to the ledger.",
};

/** Follows the payment until it is a deposit, then shows it in the page's lists too. */
function FollowTestDeposit({ sent }: { sent: TestDeposit }) {
  const { client } = useShell();
  const path = usePath();
  const refresh = useRefresh();
  const deposit = useApiQuery(
    ["test-deposit", sent.transaction_hash],
    async () =>
      (await unwrap(listDeposits({ client, query: { transaction_hash: sent.transaction_hash, limit: "1" } })))
        .data[0] ?? null,
    {
      refetchInterval: ({ state }) => (state.data ? false : DEPOSIT_POLL_MS),
    },
  ).data;
  const status = deposit?.status;
  useEffect(() => {
    if (status !== undefined) void refresh("deposits", "customer-balances");
  }, [status]);
  return (
    <div role="status" className="flex items-start gap-2">
      {status === "credited" ? (
        <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-success" />
      ) : deposit ? (
        <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
      ) : (
        <LoaderCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0 animate-spin text-info" />
      )}
      <p>
        {deposit ? (
          <>
            {OUTCOME[deposit.status]} <RecordLink href={path(`deposits/${deposit.id}`)}>See the deposit</RecordLink>
          </>
        ) : (
          <>
            1 XLM is on its way (<HashDisplay hash={sent.transaction_hash} />
            ). It shows up here within about 10 seconds.
          </>
        )}
      </p>
    </div>
  );
}

/** For a page without its own waiting message: the progress, then the deposit itself. */
export function TestDepositOutcome({ sending }: { sending: Sending }) {
  return sending.data ? <FollowTestDeposit sent={sending.data} /> : <TestDepositProgress sending={sending} />;
}
