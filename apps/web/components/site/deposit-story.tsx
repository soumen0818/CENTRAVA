import { StatusBadge } from "@centrava/ui/react";
import type { ReactNode } from "react";
import { SubHeading } from "./parts";

// One payment of 125 USDC, followed from the address to the proof. The numbers belong together in every
// step. The address really encodes this vault and customer number; the vault itself does not exist.
const EXAMPLE_VAULT = "CCYCZTEJNF6NGIFH2DL3PQBXGLLQ74MUSN74JFG5N7OIMD6XBXXOPFBV";
const EXAMPLE_ROUTING_ID = "8371926450012345678";
const EXAMPLE_ADDRESS = "WCYCZTEJNF6NGIFH2DL3PQBXGLLQ74MUSN74JFG5N7OIMD6XBXXOO5BPB277VLWVJYYEI";

function Panel({ label, children }: { label: string; children: ReactNode }) {
  return (
    <figure className="min-w-0 overflow-hidden rounded-modal border border-medium bg-canvas">
      <figcaption className="border-b border-medium bg-accent-tint px-5 py-3 text-label text-primary">
        {label}
      </figcaption>
      <div className="p-5">{children}</div>
    </figure>
  );
}

function Line({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
      <dt className="text-secondary">{name}</dt>
      <dd className="tabular-nums">{children}</dd>
    </div>
  );
}

function AddressPanel() {
  return (
    <Panel label="Deposit address of user_8842">
      <p className="font-mono text-code break-all">{EXAMPLE_ADDRESS}</p>
      <dl className="mt-5 flex flex-col gap-3 border-t border-subtle pt-4">
        <Line name="Your vault">
          <span className="font-mono text-code">
            {EXAMPLE_VAULT.slice(0, 6)}…{EXAMPLE_VAULT.slice(-6)}
          </span>
        </Line>
        <Line name="Customer number">
          <span className="font-mono text-code">{EXAMPLE_ROUTING_ID}</span>
        </Line>
      </dl>
    </Panel>
  );
}

function PaymentPanel() {
  return (
    <Panel label="A payment arrives">
      <dl className="flex flex-col gap-3">
        <Line name="Amount">
          <span className="font-medium">125.0000000 USDC</span>
        </Line>
        <Line name="Token contract">The official one for USDC</Line>
        <Line name="Paid to">Main vault, user_8842</Line>
        <Line name="Status">
          <StatusBadge kind="deposit" status="credited" />
        </Line>
      </dl>
    </Panel>
  );
}

function LedgerPanel() {
  return (
    <Panel label="Ledger entry">
      <table className="w-full tabular-nums">
        <thead className="sr-only">
          <tr>
            <th scope="col">Account</th>
            <th scope="col">Amount in USDC</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row" className="py-1.5 text-left font-normal text-secondary">
              Held in your vault
            </th>
            <td className="py-1.5 text-right">+125.0000000</td>
          </tr>
          <tr>
            <th scope="row" className="py-1.5 pb-3 text-left font-normal text-secondary">
              Owed to user_8842
            </th>
            <td className="py-1.5 pb-3 text-right">−125.0000000</td>
          </tr>
          <tr className="border-t border-medium">
            <th scope="row" className="pt-3 text-left font-medium">
              Sum
            </th>
            <td className="pt-3 text-right font-medium">0.0000000</td>
          </tr>
        </tbody>
      </table>
    </Panel>
  );
}

const WEBHOOK = `{
  "type": "deposit.credited",
  "environment": "testnet",
  "data": {
    "object": {
      "object": "deposit",
      "status": "credited",
      "amount": "1250000000",
      "amount_formatted": "125"
    }
  }
}`;

function WebhookPanel() {
  return (
    <Panel label="Signed webhook to your server (shortened)">
      <pre className="font-mono text-code whitespace-pre-wrap">
        <code>{WEBHOOK}</code>
      </pre>
    </Panel>
  );
}

function ReconciliationPanel() {
  return (
    <Panel label="Reconciliation of Main vault">
      <dl className="flex flex-col gap-3">
        <Line name="On the network">48,210.5000000 USDC</Line>
        <Line name="In the ledger">48,210.5000000 USDC</Line>
        <div className="flex items-baseline justify-between border-t border-medium pt-3 font-medium tabular-nums">
          <dt>Difference</dt>
          {/* The double line under a total: accounts that are closed and agree. */}
          <dd className="border-b-[3px] border-double pb-0.5">0.0000000 USDC</dd>
        </div>
        <Line name="Result">
          <StatusBadge kind="reconciliationRun" status="matched" />
        </Line>
      </dl>
    </Panel>
  );
}

const STEPS = [
  {
    title: "Your customer gets an address",
    text: "One address per customer, all leading to a single vault that you own. The customer number is inside the address, so there is no memo to forget.",
    panel: <AddressPanel />,
  },
  {
    title: "Centrava finds the payment and checks it",
    text: "It reads your vault’s payments from the network and keeps the original record as evidence. Only the token’s official contract counts. A copy with the same name creates no deposit.",
    panel: <PaymentPanel />,
  },
  {
    title: "The ledger records both sides",
    text: "What you hold goes up, and what you owe the customer goes up with it. The two must cancel out, or the database refuses the entry. Entries are never edited or deleted.",
    panel: <LedgerPanel />,
  },
  {
    title: "Your system hears about it",
    text: "A signed webhook tells your server. If your server is down, Centrava tries again for about 27 hours, then asks a person to look.",
    panel: <WebhookPanel />,
  },
  {
    title: "You prove that it is right",
    text: "Reconciliation asks the network what the vault really holds and compares it with the ledger at the same moment. The tolerance is zero.",
    panel: <ReconciliationPanel />,
  },
];

export function DepositStory() {
  return (
    <ol className="mt-12 md:mt-16">
      {STEPS.map(({ title, text, panel }, index) => (
        <li
          key={title}
          className="grid gap-x-16 gap-y-6 border-t border-medium py-10 md:grid-cols-2 md:py-12 last:pb-0"
        >
          <div className="flex max-w-md flex-col gap-3">
            <p
              aria-hidden="true"
              className="mb-1 flex size-9 items-center justify-center rounded-control bg-accent-tint text-[1rem] font-semibold text-info tabular-nums"
            >
              {index + 1}
            </p>
            <SubHeading>{title}</SubHeading>
            <p className="text-[1.0625rem] leading-7 text-secondary">{text}</p>
          </div>
          {panel}
        </li>
      ))}
    </ol>
  );
}
