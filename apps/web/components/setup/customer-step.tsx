"use client";

import { type Customer, createCustomer, createDepositAddress, type Destination } from "@centrava/sdk/api";
import { Button, Input, Label } from "@centrava/ui/react";
import { useMutation } from "@tanstack/react-query";
import type { FormEvent } from "react";
import { unwrap } from "../../lib/api-problem";
import { useShell } from "../shell/shell-context";
import { ProblemAlert } from "./problem-alert";

interface Props {
  readonly destination: Destination;
  /** A customer that has no deposit address on this vault yet. */
  readonly customer: Customer | null;
  readonly onChange: () => Promise<unknown>;
}

export function CustomerStep({ destination, customer, onChange }: Props) {
  const { client } = useShell();
  const save = useMutation({
    mutationFn: async (externalRef: string) => {
      const { id } = customer ?? (await unwrap(createCustomer({ client, body: { external_ref: externalRef } })));
      await unwrap(
        createDepositAddress({
          client,
          headers: { "Idempotency-Key": crypto.randomUUID() },
          body: { customer: id, destination: destination.id },
        }),
      );
    },
    // Also after a failure: the customer may exist even if creating the address failed.
    onSettled: () => onChange(),
  });

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    save.mutate(String(new FormData(event.currentTarget).get("external_ref") ?? "").trim());
  };

  return (
    <form method="post" onSubmit={onSubmit} className="flex flex-col gap-4">
      {customer === null ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="external_ref">Your ID for the customer</Label>
          <Input
            id="external_ref"
            name="external_ref"
            className="font-mono"
            defaultValue="test-customer-1"
            required
            maxLength={255}
            aria-describedby="external-ref-hint"
          />
          <p id="external-ref-hint" className="text-caption text-secondary">
            The ID this customer has in your own system. Do not use a name or an email address.
          </p>
        </div>
      ) : (
        <p className="text-secondary">
          Customer <strong className="font-mono text-primary">{customer.external_ref}</strong> has no deposit address on{" "}
          {destination.label} yet.
        </p>
      )}
      <ProblemAlert error={save.error} />
      <Button type="submit" className="self-start" disabled={save.isPending}>
        {save.isPending ? "Creating…" : customer === null ? "Create customer and address" : "Create deposit address"}
      </Button>
    </form>
  );
}
