"use client";

import { type Destination, listAssets, listDestinations, listExceptions } from "@centrava/sdk/api";
import { middleTruncate } from "@centrava/ui";
import { keepPreviousData, type QueryKey, type UseQueryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { unwrap } from "../../lib/api-problem";
import { useShell } from "../shell/shell-context";

/** How often open pages ask for news. Deposits are credited within about 10 seconds. */
export const LIVE_POLL_MS = 10_000;

/** A query scoped to the page's organization and environment, so caches never mix. */
export function useApiQuery<T>(
  key: QueryKey,
  queryFn: () => Promise<T>,
  options: Pick<UseQueryOptions<T>, "enabled" | "refetchInterval"> & { keepPrevious?: boolean } = {},
) {
  const { organization, environment } = useShell();
  const { keepPrevious = false, ...rest } = options;
  return useQuery<T>({
    queryKey: [organization.id, environment, ...key],
    queryFn,
    ...rest,
    ...(keepPrevious ? { placeholderData: keepPreviousData } : {}),
  });
}

/** Asks again for everything under these keys, after a change. */
export function useRefresh() {
  const { organization, environment } = useShell();
  const queryClient = useQueryClient();
  return (...names: string[]) =>
    Promise.all(names.map((name) => queryClient.invalidateQueries({ queryKey: [organization.id, environment, name] })));
}

/**
 * Destinations by ID, to show their names. An unknown one (still loading, over 100, or no permission)
 * shows its ID, shortened: a whole one makes tables wider than the page.
 */
export function useDestinations() {
  const { client, permissions } = useShell();
  const query = useApiQuery(
    ["destinations"],
    async () => (await unwrap(listDestinations({ client, query: { limit: "100" } }))).data,
    { enabled: permissions.has("destinations:read") },
  );
  const byId = new Map<string, Destination>((query.data ?? []).map((d) => [d.id, d]));
  return {
    list: query.data ?? [],
    nameOf: (id: string) => byId.get(id)?.label ?? middleTruncate(id, 8, 4),
    get: (id: string) => byId.get(id),
  };
}

export function useAssets() {
  const { client } = useShell();
  return useApiQuery(["assets"], async () => (await unwrap(listAssets({ client }))).data).data ?? [];
}

/** The newest exceptions that still need work (at most 100). One request for the menu and the overview. */
export function useExceptionQueue() {
  const { client, permissions } = useShell();
  return useApiQuery(
    ["open-exceptions"],
    () => unwrap(listExceptions({ client, query: { status: ["open", "investigating"], limit: "100" } })),
    { enabled: permissions.has("exceptions:read"), refetchInterval: 60_000 },
  );
}

/** How many still need work: `12`, or `99+`. Null while unknown or not permitted. */
export function useOpenExceptions(): string | null {
  const { data } = useExceptionQueue();
  if (data === undefined) return null;
  return data.has_more || data.data.length > 99 ? "99+" : String(data.data.length);
}
