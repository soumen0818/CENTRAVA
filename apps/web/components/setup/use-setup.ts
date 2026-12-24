"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { loadFirstDeposit, loadSetup, type Setup } from "../../lib/setup-progress";
import { useShell } from "../shell/shell-context";

/** How often the page asks whether the payment has arrived (it is credited within about 10 s). */
export const DEPOSIT_POLL_MS = 2_000;

export function useSetup() {
  const { client, organization, environment } = useShell();
  const queryClient = useQueryClient();
  const queryKey = ["setup", organization.id, environment];
  const query = useQuery({ queryKey, queryFn: () => loadSetup(client) });
  return { query, refresh: () => queryClient.invalidateQueries({ queryKey }) };
}

/** The deposit to the setup's address; asks again until there is one. */
export function useFirstDeposit(setup: Setup | undefined, { live }: { live: boolean }) {
  const { client, organization, environment } = useShell();
  const address = setup?.address?.id ?? null;
  return useQuery({
    queryKey: ["setup-deposit", organization.id, environment, address],
    queryFn: () => loadFirstDeposit(client, address as string),
    enabled: address !== null,
    refetchInterval: (query) => (live && !query.state.data ? DEPOSIT_POLL_MS : false),
  });
}
