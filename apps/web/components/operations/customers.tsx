"use client";

import {
  type Balance,
  type Customer,
  createCustomer,
  createDepositAddress,
  type DepositAddress,
  disableDepositAddress,
  getCustomer,
  listCustomerBalances,
  listCustomers,
  listDepositAddresses,
} from "@centrava/sdk/api";
import {
  AddressDisplay,
  AmountDisplay,
  Badge,
  Button,
  ConfirmActionDialog,
  type DataColumn,
  DataTable,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Input,
  Label,
  PermissionGate,
  QrCode,
  Select,
  Skeleton,
  TimeDisplay,
} from "@centrava/ui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useRef, useState } from "react";
import { unwrap } from "../../lib/api-problem";
import { readCursor } from "../../lib/list-filters";
import { ProblemAlert } from "../setup/problem-alert";
import { canSendTestDeposit, SendTestDepositButton, TestDepositOutcome, useTestDeposit } from "../setup/test-deposit";
import { useShell } from "../shell/shell-context";
import { CustomerDeposits } from "./deposits";
import { DestinationLink, RecordLink, Section, usePath } from "./movement-parts";
import { Facts, ListView, PageHeader, QueryError, RecordView, StaleData } from "./page-parts";
import { useApiQuery, useDestinations } from "./queries";

const CANNOT_WRITE = "Your role cannot change customers. Ask an owner, admin, developer or operator.";

function CustomerStatus({ status }: { status: Customer["status"] }) {
  return status === "active" ? <Badge tone="success">Active</Badge> : <Badge>Archived</Badge>;
}

function CreateCustomer() {
  const { client, permissions } = useShell();
  const router = useRouter();
  const path = usePath();
  const [open, setOpen] = useState(false);
  const save = useMutation({
    mutationFn: (body: { external_ref: string; display_name?: string }) => unwrap(createCustomer({ client, body })),
    onSuccess: (customer) => router.push(path(`customers/${customer.id}`)),
  });
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = String(form.get("display_name") ?? "").trim();
    save.mutate({
      external_ref: String(form.get("external_ref") ?? "").trim(),
      ...(name === "" ? {} : { display_name: name }),
    });
  };
  const change = (next: boolean) => {
    if (next) save.reset();
    setOpen(next);
  };
  return (
    <Dialog open={open} onOpenChange={change}>
      <PermissionGate allowed={permissions.has("customers:write")} reason={CANNOT_WRITE}>
        <Button onClick={() => change(true)}>Create customer</Button>
      </PermissionGate>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Create a customer</DialogTitle>
          <DialogDescription>One of your own users, who will get their own deposit address.</DialogDescription>
        </DialogHeader>
        <form method="post" onSubmit={onSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="external_ref">Your ID for the customer</Label>
            <Input
              id="external_ref"
              name="external_ref"
              className="font-mono"
              required
              maxLength={255}
              autoComplete="off"
              spellCheck={false}
              aria-describedby="external-ref-hint"
            />
            <p id="external-ref-hint" className="text-caption text-secondary">
              The ID they have in your system. It cannot be changed later. Do not use a name or an email address.
            </p>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="display_name">Label (optional)</Label>
            <Input id="display_name" name="display_name" maxLength={200} autoComplete="off" />
          </div>
          <ProblemAlert error={save.error} />
          <Button type="submit" className="self-end" disabled={save.isPending}>
            {save.isPending ? "Creating…" : "Create customer"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The API finds a customer by their exact ID; there is no partial search. */
function FindCustomer({ value }: { value: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const typed = String(new FormData(event.currentTarget).get("external_ref") ?? "").trim();
    router.push(typed === "" ? pathname : `${pathname}?external_ref=${encodeURIComponent(typed)}`);
  };
  return (
    <form
      key={value}
      method="post"
      onSubmit={onSubmit}
      aria-label="Find a customer"
      className="flex max-w-md items-end gap-2"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <Label htmlFor="find-customer">Your customer ID (exact)</Label>
        <Input
          id="find-customer"
          name="external_ref"
          defaultValue={value}
          maxLength={255}
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      <Button type="submit" variant="secondary">
        Find
      </Button>
    </form>
  );
}

export function CustomersPage() {
  const { client } = useShell();
  const path = usePath();
  const params = useSearchParams();
  const cursor = readCursor(params, "cus");
  const externalRef = params.get("external_ref")?.trim() ?? "";
  const query = useApiQuery(
    ["customers", externalRef, cursor],
    () =>
      unwrap(
        listCustomers({
          client,
          query: {
            ...(externalRef === "" ? {} : { external_ref: externalRef }),
            ...(cursor ? { starting_after: cursor } : {}),
          },
        }),
      ),
    { keepPrevious: true },
  );
  const columns: [DataColumn<Customer>, ...DataColumn<Customer>[]] = [
    {
      id: "ref",
      header: "Your ID",
      cell: (customer) => (
        <RecordLink href={path(`customers/${customer.id}`)}>
          <span className="font-mono text-code break-all">{customer.external_ref}</span>
        </RecordLink>
      ),
    },
    { id: "label", header: "Label", cell: (c) => c.display_name ?? <span className="text-secondary">None</span> },
    { id: "status", header: "Status", cell: (c) => <CustomerStatus status={c.status} /> },
    { id: "created", header: "Created", hideBelow: "md", cell: (c) => <TimeDisplay at={c.created_at} /> },
  ];
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Customers"
        description="Your own users, each with their own deposit addresses."
        actions={<CreateCustomer />}
      />
      <FindCustomer value={externalRef} />
      <ListView
        label="Customers"
        query={query}
        columns={columns}
        empty={
          externalRef === ""
            ? {
                title: "No customers yet",
                description: "Create one here, or let your own system create them through the API.",
              }
            : {
                title: "No customer has this ID",
                description: "The whole ID must match, including capital letters.",
                action: <RecordLink href={path("customers")}>Show all customers</RecordLink>,
              }
        }
      />
    </div>
  );
}

function AddressQr({ address }: { address: DepositAddress }) {
  const { environment } = useShell();
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="secondary" size="sm">
          Show QR code
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Deposit address{environment === "testnet" ? " (Testnet)" : ""}</DialogTitle>
          <DialogDescription>{address.instructions.summary}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col items-center gap-3">
          <QrCode value={address.address} label="QR code of the deposit address" />
          <AddressDisplay address={address.address} truncate={false} />
          {address.memo ? (
            <p>
              The payment must also carry the memo <strong className="font-mono">{address.memo.value}</strong>.
            </p>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function DisableAddress({ address, onDone }: { address: DepositAddress; onDone: () => Promise<unknown> }) {
  const { client, environment, permissions } = useShell();
  const [open, setOpen] = useState(false);
  return (
    <>
      <PermissionGate allowed={permissions.has("deposit_addresses:write")} reason={CANNOT_WRITE}>
        <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
          Disable
        </Button>
      </PermissionGate>
      <ConfirmActionDialog
        open={open}
        onOpenChange={setOpen}
        environment={environment}
        title={`Disable the address ${address.address.slice(0, 4)}…${address.address.slice(-4)}?`}
        description="This cannot be undone. Later payments to it still reach your vault, but are held in suspense for review instead of being credited to this customer. Make sure the customer no longer uses it."
        confirmLabel="Disable address"
        onConfirm={async () => {
          await unwrap(disableDepositAddress({ client, path: { id: address.id } }));
          await onDone();
        }}
      />
    </>
  );
}

function CreateAddress({
  customer,
  addresses,
  onDone,
}: {
  customer: Customer;
  addresses: readonly DepositAddress[];
  onDone: () => Promise<unknown>;
}) {
  const { client, permissions } = useShell();
  const { list } = useDestinations();
  // One active address per destination: offer only destinations that miss one.
  const covered = new Set(addresses.filter((a) => a.status === "active").map((a) => a.destination));
  const available = list.filter((d) => d.status === "active" && !covered.has(d.id));
  // The same key while retrying the same choice, so a lost answer never creates a second address.
  const attempt = useRef<{ destination: string; key: string } | null>(null);
  const save = useMutation({
    mutationFn: (destination: string) => {
      if (attempt.current?.destination !== destination) attempt.current = { destination, key: crypto.randomUUID() };
      return unwrap(
        createDepositAddress({
          client,
          headers: { "Idempotency-Key": attempt.current.key },
          body: { customer: customer.id, destination },
        }),
      );
    },
    onSuccess: () => {
      attempt.current = null;
      return onDone();
    },
  });
  if (customer.status !== "active" || available.length === 0) return null;
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!permissions.has("deposit_addresses:write")) return;
    save.mutate(String(new FormData(event.currentTarget).get("destination")));
  };
  return (
    <form method="post" onSubmit={onSubmit} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex min-w-48 flex-col gap-1">
          <Label htmlFor="address-destination">New address on</Label>
          <Select id="address-destination" name="destination">
            {available.map((d) => (
              <option key={d.id} value={d.id}>
                {d.label}
              </option>
            ))}
          </Select>
        </div>
        <PermissionGate allowed={permissions.has("deposit_addresses:write")} reason={CANNOT_WRITE}>
          <Button type="submit" variant="secondary" disabled={save.isPending}>
            {save.isPending ? "Creating…" : "Create deposit address"}
          </Button>
        </PermissionGate>
      </div>
      <ProblemAlert error={save.error} />
    </form>
  );
}

function AddressRow({ address, onChange }: { address: DepositAddress; onChange: () => Promise<unknown> }) {
  const sending = useTestDeposit(address);
  const testable = canSendTestDeposit(useDestinations().get(address.destination));
  return (
    <li className="flex flex-col gap-3 py-3 first:pt-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <AddressDisplay address={address.address} truncate={address.status !== "active"} />
          <span className="flex flex-wrap items-center gap-2 text-caption text-secondary">
            {address.status === "active" ? <Badge tone="success">Active</Badge> : <Badge>Disabled</Badge>}
            <span>
              on <DestinationLink id={address.destination} />
            </span>
            <span>
              created <TimeDisplay at={address.created_at} />
            </span>
          </span>
        </div>
        {address.status === "active" ? (
          <div className="flex flex-wrap gap-2">
            {testable ? <SendTestDepositButton sending={sending} size="sm" /> : null}
            <AddressQr address={address} />
            <DisableAddress address={address} onDone={onChange} />
          </div>
        ) : null}
      </div>
      <TestDepositOutcome sending={sending} />
    </li>
  );
}

function Addresses({ customer }: { customer: Customer }) {
  const { client, organization, environment } = useShell();
  const queryClient = useQueryClient();
  const key = ["addresses", customer.id];
  const query = useApiQuery(key, async () =>
    unwrap(listDepositAddresses({ client, query: { customer: customer.id, limit: "100" } })),
  );
  const refresh = () => queryClient.invalidateQueries({ queryKey: [organization.id, environment, ...key] });
  if (query.isPending) return <Skeleton className="h-16 w-full" />;
  if (query.data === undefined) return <QueryError error={query.error as Error} onRetry={() => void query.refetch()} />;
  const addresses = query.data.data;
  return (
    <>
      {addresses.length === 0 ? (
        <p className="text-secondary">None yet. Create one, and give it to the customer to pay to.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-[var(--border-subtle)]">
          {addresses.map((address) => (
            <AddressRow key={address.id} address={address} onChange={refresh} />
          ))}
        </ul>
      )}
      {query.data.has_more ? <p className="text-secondary">Only the newest 100 addresses are shown.</p> : null}
      <CreateAddress customer={customer} addresses={addresses} onDone={refresh} />
    </>
  );
}

const BALANCE_COLUMNS: [DataColumn<Balance>, ...DataColumn<Balance>[]] = [
  { id: "asset", header: "Asset", cell: (b) => b.asset.symbol },
  {
    id: "amount",
    header: "You owe the customer",
    align: "end",
    cell: (b) => <AmountDisplay raw={b.amount} decimals={b.asset.decimals} asset={b.asset.symbol} />,
  },
];

function Balances({ customer }: { customer: Customer }) {
  const { client, permissions } = useShell();
  const query = useApiQuery(
    ["customer-balances", customer.id],
    async () => (await unwrap(listCustomerBalances({ client, path: { id: customer.id } }))).data,
    { enabled: permissions.has("balances:read") },
  );
  if (!permissions.has("balances:read")) return <p className="text-secondary">Your role cannot see balances.</p>;
  if (query.isPending) return <Skeleton className="h-10 w-full" />;
  if (query.data === undefined) return <QueryError error={query.error as Error} onRetry={() => void query.refetch()} />;
  if (query.data.length === 0) return <p className="text-secondary">Nothing credited yet.</p>;
  return <DataTable label="Balances" columns={BALANCE_COLUMNS} rows={query.data} rowKey={(b) => b.asset.id} />;
}

function CustomerRecord({ customer }: { customer: Customer }) {
  const { permissions } = useShell();
  const metadata = Object.entries(customer.metadata);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3">
            <span className="font-mono break-all">{customer.external_ref}</span>
            <CustomerStatus status={customer.status} />
          </span>
        }
        description={customer.display_name}
      />
      <StaleData />
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <Section title="Profile">
          <Facts
            items={[
              [
                "Centrava ID",
                <span key="i" className="font-mono text-code break-all">
                  {customer.id}
                </span>,
              ],
              ["Created", <TimeDisplay key="c" at={customer.created_at} format="full" />],
              ...metadata.map(([name, value]) => [name, value] as const),
            ]}
          />
        </Section>
        <Section title="Balances">
          <Balances customer={customer} />
        </Section>
      </div>
      <Section title="Deposit addresses">
        <Addresses customer={customer} />
      </Section>
      {permissions.has("deposits:read") ? (
        <section className="flex flex-col gap-3">
          <h2 className="text-section">Deposits</h2>
          <CustomerDeposits customer={customer.id} />
        </section>
      ) : null}
    </div>
  );
}

export function CustomerPage({ id }: { id: string }) {
  const { client } = useShell();
  const query = useApiQuery(["customer", id], () => unwrap(getCustomer({ client, path: { id } })));
  return (
    <RecordView query={query} noun="customer">
      {(customer) => <CustomerRecord customer={customer} />}
    </RecordView>
  );
}
