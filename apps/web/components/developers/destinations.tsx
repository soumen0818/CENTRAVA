"use client";

import {
  allowDestinationAsset,
  type Destination,
  disallowDestinationAsset,
  getDestination,
  listDestinations,
  updateDestination,
} from "@centrava/sdk/api";
import {
  AddressDisplay,
  Button,
  ConfirmActionDialog,
  type DataColumn,
  DataTable,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  PermissionGate,
  Select,
  StatusBadge,
  TimeDisplay,
} from "@centrava/ui/react";
import { useMutation } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, type ReactNode, useState } from "react";
import { unwrap } from "../../lib/api-problem";
import { readCursor } from "../../lib/list-filters";
import { RecordLink, Section, usePath } from "../operations/movement-parts";
import { Facts, ListView, PageHeader, RecordView, StaleData } from "../operations/page-parts";
import { useApiQuery, useAssets, useRefresh } from "../operations/queries";
import { DestinationStep } from "../setup/destination-step";
import { ProblemAlert } from "../setup/problem-alert";
import { useShell } from "../shell/shell-context";

const CANNOT_WRITE = "Your role cannot change destinations. Ask an owner, admin or developer.";

type DestinationAsset = Destination["allowed_assets"][number];

/** A button only members with `destinations:write` can use. */
function WriteGate({ children }: { children: Parameters<typeof PermissionGate>[0]["children"] }) {
  return (
    <PermissionGate allowed={useShell().permissions.has("destinations:write")} reason={CANNOT_WRITE}>
      {children}
    </PermissionGate>
  );
}

function useDestinationChanged() {
  const refresh = useRefresh();
  return () => refresh("destinations", "destination", "destination-list", "quick-start");
}

function AddDestination() {
  const router = useRouter();
  const path = usePath();
  const changed = useDestinationChanged();
  const [open, setOpen] = useState(false);
  return (
    <>
      <WriteGate>
        <Button onClick={() => setOpen(true)}>Add destination</Button>
      </WriteGate>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add a destination</DialogTitle>
            <DialogDescription>
              A vault contract you control. Centrava records payments to it from now on, and can never move its funds.
            </DialogDescription>
          </DialogHeader>
          <DestinationStep
            destination={null}
            onChange={changed}
            onSaved={(id) => router.push(path(`developers/destinations/${id}`))}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}

export function DestinationsPage() {
  const { client } = useShell();
  const path = usePath();
  const cursor = readCursor(useSearchParams(), "dst");
  const query = useApiQuery(
    ["destination-list", cursor],
    () => unwrap(listDestinations({ client, query: cursor ? { starting_after: cursor } : {} })),
    { keepPrevious: true },
  );
  const columns: [DataColumn<Destination>, ...DataColumn<Destination>[]] = [
    {
      id: "label",
      header: "Name",
      cell: (d) => <RecordLink href={path(`developers/destinations/${d.id}`)}>{d.label}</RecordLink>,
    },
    { id: "address", header: "Address", cell: (d) => <AddressDisplay address={d.address} /> },
    { id: "status", header: "Status", cell: (d) => <StatusBadge kind="destination" status={d.status} /> },
    {
      id: "assets",
      header: "Accepts",
      hideBelow: "md",
      cell: (d) =>
        d.allowed_assets.length === 0 ? "No asset yet" : d.allowed_assets.map((asset) => asset.symbol).join(", "),
    },
    { id: "created", header: "Added", hideBelow: "lg", cell: (d) => <TimeDisplay at={d.created_at} /> },
  ];
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Destinations"
        description="The vault contracts where you receive deposits."
        actions={<AddDestination />}
      />
      <StaleData />
      <ListView
        label="Destinations"
        query={query}
        columns={columns}
        empty={{
          title: "No destinations yet",
          description: "Add your vault. If you do not have one, the form shows the commands that deploy it.",
        }}
      />
    </div>
  );
}

function Rename({ destination }: { destination: Destination }) {
  const { client } = useShell();
  const changed = useDestinationChanged();
  const [open, setOpen] = useState(false);
  const save = useMutation({
    mutationFn: (label: string) => unwrap(updateDestination({ client, path: { id: destination.id }, body: { label } })),
    onSuccess: async () => {
      await changed();
      setOpen(false);
    },
  });
  const change = (next: boolean) => {
    if (next) save.reset();
    setOpen(next);
  };
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    save.mutate(String(new FormData(event.currentTarget).get("label") ?? "").trim());
  };
  return (
    <>
      <WriteGate>
        <Button variant="secondary" size="sm" onClick={() => change(true)}>
          Rename
        </Button>
      </WriteGate>
      <Dialog open={open} onOpenChange={change}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename the destination</DialogTitle>
            <DialogDescription>Only the name changes. The address never does.</DialogDescription>
          </DialogHeader>
          <form method="post" onSubmit={onSubmit} className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="rename">Name</Label>
              <Input id="rename" name="label" defaultValue={destination.label} required maxLength={100} />
            </div>
            <ProblemAlert error={save.error} />
            <Button type="submit" className="self-end" disabled={save.isPending}>
              {save.isPending ? "Saving…" : "Save name"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

function ChangeStatus({
  destination,
  to,
  button,
  title,
  description,
  typeName = false,
}: {
  destination: Destination;
  to: Destination["status"];
  button: string;
  title: string;
  description: ReactNode;
  typeName?: boolean;
}) {
  const { client, environment } = useShell();
  const changed = useDestinationChanged();
  const [open, setOpen] = useState(false);
  return (
    <>
      <WriteGate>
        <Button variant={to === "archived" ? "ghost" : "secondary"} size="sm" onClick={() => setOpen(true)}>
          {button}
        </Button>
      </WriteGate>
      <ConfirmActionDialog
        open={open}
        onOpenChange={setOpen}
        environment={environment}
        title={title}
        description={description}
        confirmLabel={`${button} destination`}
        tone={to === "active" ? "primary" : "danger"}
        {...(typeName ? { confirmationText: destination.label } : {})}
        onConfirm={async () => {
          await unwrap(updateDestination({ client, path: { id: destination.id }, body: { status: to } }));
          await changed();
        }}
      />
    </>
  );
}

function RemoveAsset({ destination, asset }: { destination: Destination; asset: DestinationAsset }) {
  const { client, environment } = useShell();
  const changed = useDestinationChanged();
  const [open, setOpen] = useState(false);
  return (
    <>
      <WriteGate>
        <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
          Remove<span className="sr-only"> {asset.symbol}</span>
        </Button>
      </WriteGate>
      <ConfirmActionDialog
        open={open}
        onOpenChange={setOpen}
        environment={environment}
        title={`Stop accepting ${asset.symbol} on “${destination.label}”?`}
        description="Later payments in it create no deposits and are credited to nobody. Each one is reported as an exception instead."
        confirmLabel={`Stop accepting ${asset.symbol}`}
        onConfirm={async () => {
          await unwrap(disallowDestinationAsset({ client, path: { id: destination.id, asset: asset.id } }));
          await changed();
        }}
      />
    </>
  );
}

function AcceptedAssets({ destination }: { destination: Destination }) {
  const { client } = useShell();
  const changed = useDestinationChanged();
  const catalogue = useAssets();
  const accepted = new Set(destination.allowed_assets.map((asset) => asset.id));
  const available = catalogue.filter((asset) => asset.verified && !accepted.has(asset.id));
  const editable = destination.status !== "archived";
  const add = useMutation({
    mutationFn: (asset: string) => unwrap(allowDestinationAsset({ client, path: { id: destination.id, asset } })),
    onSuccess: () => changed(),
  });
  const columns: [DataColumn<DestinationAsset>, ...DataColumn<DestinationAsset>[]] = [
    { id: "symbol", header: "Asset", cell: (asset) => asset.symbol },
    { id: "contract", header: "Token contract", cell: (asset) => <AddressDisplay address={asset.contract_id} /> },
    ...(editable
      ? [
          {
            id: "actions",
            header: "Actions",
            align: "end" as const,
            cell: (asset: DestinationAsset) => <RemoveAsset destination={destination} asset={asset} />,
          },
        ]
      : []),
  ];
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    add.mutate(String(new FormData(event.currentTarget).get("asset")));
  };
  return (
    <>
      <p className="text-secondary">
        Only these tokens create deposits. Anyone can make a token called “USDC”, so what counts is the contract, not
        the name.
      </p>
      {destination.allowed_assets.length === 0 ? (
        <p>None yet: payments to this destination create no deposits.</p>
      ) : (
        <DataTable label="Accepted assets" columns={columns} rows={destination.allowed_assets} rowKey={(a) => a.id} />
      )}
      {editable && available.length > 0 ? (
        <form method="post" onSubmit={onSubmit} className="flex flex-wrap items-end gap-2">
          <div className="flex min-w-48 flex-col gap-1">
            <Label htmlFor="add-asset">Accept another asset</Label>
            <Select id="add-asset" name="asset">
              {available.map((asset) => (
                <option key={asset.id} value={asset.id}>
                  {asset.symbol} ({asset.name})
                </option>
              ))}
            </Select>
          </div>
          <WriteGate>
            <Button type="submit" variant="secondary" disabled={add.isPending}>
              {add.isPending ? "Adding…" : "Accept"}
            </Button>
          </WriteGate>
        </form>
      ) : null}
      <ProblemAlert error={add.error} />
    </>
  );
}

function DestinationRecord({ destination }: { destination: Destination }) {
  const path = usePath();
  const { status, label } = destination;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3">
            <span className="break-words">{label}</span>
            <StatusBadge kind="destination" status={status} />
          </span>
        }
        description={<span className="font-mono text-code break-all">{destination.id}</span>}
        actions={
          status === "archived" ? null : (
            <>
              <Rename destination={destination} />
              {status === "active" ? (
                <ChangeStatus
                  destination={destination}
                  to="allocation_paused"
                  button="Pause"
                  title={`Pause “${label}”?`}
                  description="No new deposit addresses can be created on it. Existing addresses keep working, and payments are still recorded. You can resume at any time."
                />
              ) : (
                <ChangeStatus
                  destination={destination}
                  to="active"
                  button="Resume"
                  title={`Resume “${label}”?`}
                  description="New deposit addresses can be created on it again."
                />
              )}
              <ChangeStatus
                destination={destination}
                to="archived"
                button="Archive"
                title={`Archive “${label}”?`}
                description="This is final: the destination can never be changed or used for new addresses again. Payments to its existing addresses are still recorded."
                typeName
              />
            </>
          )
        }
      />
      <StaleData />
      <Section title="Details">
        <Facts
          items={[
            ["Address", <AddressDisplay key="a" address={destination.address} truncate={false} />],
            ["Network", destination.network],
            [
              "Watched from",
              destination.watch_from_ledger === null
                ? "Not watched yet"
                : `Ledger ${destination.watch_from_ledger}. Earlier payments are not recorded.`,
            ],
            ["Added", <TimeDisplay key="t" at={destination.created_at} format="full" />],
            [
              "Activity",
              <span key="l" className="flex flex-wrap gap-x-4">
                <RecordLink href={path(`deposits?destination=${destination.id}`)}>Deposits</RecordLink>
                <RecordLink href={path(`outflows?destination=${destination.id}`)}>Outflows</RecordLink>
                <RecordLink href={path("balances")}>Balances</RecordLink>
              </span>,
            ],
          ]}
        />
      </Section>
      <Section title="Accepted assets">
        <AcceptedAssets destination={destination} />
      </Section>
    </div>
  );
}

export function DestinationPage({ id }: { id: string }) {
  const { client } = useShell();
  const query = useApiQuery(["destination", id], () => unwrap(getDestination({ client, path: { id } })));
  return (
    <RecordView query={query} noun="destination">
      {(destination) => <DestinationRecord destination={destination} />}
    </RecordView>
  );
}
