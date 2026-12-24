"use client";

import type { Client, Member } from "@centrava/sdk/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createContext, type ReactNode, useContext, useMemo, useState } from "react";
import { createDashboardClient } from "../../lib/api-client";
import { ApiProblem } from "../../lib/api-problem";
import type { EnvironmentName } from "../../lib/navigation";

export interface ShellOrganization {
  /** Public ID (`org_…`), sent as `Centrava-Organization`. */
  readonly id: string;
  readonly slug: string;
  readonly name: string;
}

export interface ShellValue {
  readonly organization: ShellOrganization;
  readonly organizations: readonly ShellOrganization[];
  readonly environment: EnvironmentName;
  readonly mainnetEnabled: boolean;
  readonly permissions: ReadonlySet<string>;
  /** For the few rules that are about the role itself (only owners manage owners). */
  readonly memberRole: Member["role"];
  readonly user: { readonly email: string; readonly name: string };
  /** API client for this page's organization and environment (through the `/api` proxy). */
  readonly client: Client;
}

/** Once, for a network or server failure. Asking again never changes a refusal or a "not found". */
function retryOnce(failures: number, error: Error): boolean {
  return failures < 1 && !(error instanceof ApiProblem && error.status < 500);
}

const ShellContext = createContext<ShellValue | null>(null);

export function useShell(): ShellValue {
  const value = useContext(ShellContext);
  if (value === null) throw new Error("useShell must be used inside <ShellProvider>");
  return value;
}

export interface ShellProviderProps extends Omit<ShellValue, "client" | "permissions"> {
  readonly permissions: readonly string[];
  readonly children: ReactNode;
}

export function ShellProvider({
  children,
  organization,
  organizations,
  environment,
  mainnetEnabled,
  permissions,
  memberRole,
  user,
}: ShellProviderProps) {
  // One cache per browser tab; data is refetched on focus so two tabs never show stale state for long.
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { staleTime: 10_000, retry: retryOnce } } }),
  );
  const permissionKey = permissions.join(",");
  const value = useMemo<ShellValue>(
    () => ({
      organization,
      organizations,
      environment,
      mainnetEnabled,
      memberRole,
      user,
      permissions: new Set(permissionKey === "" ? [] : permissionKey.split(",")),
      client: createDashboardClient(environment, { organization: organization.id }),
    }),
    [organization, organizations, environment, mainnetEnabled, memberRole, user, permissionKey],
  );
  return (
    <QueryClientProvider client={queryClient}>
      <ShellContext.Provider value={value}>{children}</ShellContext.Provider>
    </QueryClientProvider>
  );
}
