"use client";

import { allowDestinationAsset, createDestination, type Destination, listAssets } from "@centrava/sdk/api";
import { AddressDisplay, Button, CodeSnippet, ErrorState, Input, Label, Skeleton } from "@centrava/ui/react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { unwrap } from "../../lib/api-problem";
import { vaultAddressProblem } from "../../lib/setup-progress";
import { deployVaultCommands } from "../../lib/stellar-commands";
import { useShell } from "../shell/shell-context";
import { ProblemAlert } from "./problem-alert";

interface NewDestination {
  readonly address: string;
  readonly label: string;
  readonly assets: readonly string[];
}

interface Props {
  /** A registered vault that accepts no asset yet; null when there is no vault. */
  readonly destination: Destination | null;
  readonly onChange: () => Promise<unknown>;
  /** The vault is registered and accepts the chosen assets. */
  readonly onSaved?: (id: string) => void;
}

export function DestinationStep({ destination: registered, onChange, onSaved }: Props) {
  const { client, organization, environment } = useShell();
  // Kept if adding an asset fails, so trying again does not register the vault twice.
  const [created, setCreated] = useState<Destination | null>(null);
  const destination = registered ?? created;
  const [invalid, setInvalid] = useState<string | null>(null);
  const catalogue = useQuery({
    queryKey: ["assets", organization.id, environment],
    queryFn: async () => (await unwrap(listAssets({ client }))).data.filter((asset) => asset.verified),
  });

  const save = useMutation({
    mutationFn: async (input: NewDestination) => {
      let target = destination;
      if (target === null) {
        target = await unwrap(createDestination({ client, body: { address: input.address, label: input.label } }));
        setCreated(target);
      }
      const { id } = target;
      for (const asset of input.assets) await unwrap(allowDestinationAsset({ client, path: { id, asset } }));
      return id;
    },
    onSuccess: (id) => onSaved?.(id),
    // Also after a failure: the vault may be registered even if adding an asset failed.
    onSettled: () => onChange(),
  });

  if (catalogue.isPending) return <Skeleton className="h-40 w-full" />;
  if (catalogue.isError) {
    return <ErrorState message={catalogue.error.message} onRetry={() => void catalogue.refetch()} />;
  }
  const assets = catalogue.data;
  const [first] = assets;
  if (first === undefined) {
    return (
      <ErrorState
        title="No assets are available"
        message="This installation has no assets for this network yet. Whoever runs it must add them (in local development: pnpm db:seed)."
        onRetry={() => void catalogue.refetch()}
      />
    );
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const address = String(form.get("address") ?? "").trim();
    const chosen = form.getAll("asset").map(String);
    const problem =
      (destination === null ? vaultAddressProblem(address) : null) ??
      (chosen.length === 0 ? "Choose at least one asset: payments in other assets create no deposits." : null);
    setInvalid(problem);
    if (problem === null) {
      save.mutate({ address, label: String(form.get("label") ?? "").trim(), assets: chosen });
    }
  };

  return (
    <div className="flex flex-col gap-5">
      {destination === null && first.network !== "stellar:mainnet" ? (
        <details className="rounded-card border border-subtle px-4 py-3">
          <summary className="cursor-pointer text-label font-medium">I do not have a vault yet</summary>
          <div className="mt-3 flex flex-col gap-3 text-secondary">
            <p>
              Deploy our open-source vault with your own key. Centrava never sees the key and can never move your funds.
              You need Node.js, pnpm, Rust, a C compiler and the Stellar CLI
              {first.network === "stellar:local" ? "; run the commands in the folder where you cloned Centrava" : ""}.
              The last command prints the vault address.
            </p>
            <CodeSnippet
              title="Deploy a vault"
              samples={[{ id: "shell", label: "Shell", code: deployVaultCommands(first.network) }]}
            />
            <p>The vault is unaudited and for testnet only.</p>
          </div>
        </details>
      ) : destination === null ? null : (
        <p className="text-secondary">
          <strong className="text-primary">{destination.label}</strong> is registered (
          <AddressDisplay address={destination.address} />
          ), but accepts no asset yet.
        </p>
      )}
      <form method="post" onSubmit={onSubmit} className="flex flex-col gap-4">
        {destination === null ? (
          <>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="address">Vault address</Label>
              <Input
                id="address"
                name="address"
                className="font-mono"
                placeholder="C…"
                required
                spellCheck={false}
                autoComplete="off"
                autoCapitalize="characters"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="label">Name</Label>
              <Input id="label" name="label" defaultValue="Main vault" required maxLength={100} />
            </div>
          </>
        ) : null}
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 text-label font-medium">Assets you accept</legend>
          {assets.map((asset) => (
            <label key={asset.id} className="flex items-center gap-2">
              <input
                type="checkbox"
                name="asset"
                value={asset.id}
                defaultChecked={assets.length === 1}
                className="size-4 accent-[var(--accent)]"
              />
              <span>
                {asset.symbol} <span className="text-secondary">{asset.name}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {invalid ? (
          <p role="alert" className="text-label text-danger">
            {invalid}
          </p>
        ) : (
          <ProblemAlert error={save.error} />
        )}
        <Button type="submit" className="self-start" disabled={save.isPending}>
          {save.isPending ? "Checking on the network…" : destination === null ? "Add vault" : "Accept these assets"}
        </Button>
      </form>
    </div>
  );
}
