// What each role is for, in plain language (security-architecture.md §2.2). The API decides what a
// role may do; a test keeps the names identical.
import type { Member } from "@centrava/sdk/api";

export type RoleName = Member["role"];

export const ROLE_INFO: Readonly<Record<RoleName, { readonly label: string; readonly description: string }>> = {
  owner: { label: "Owner", description: "Everything, including making and removing other owners." },
  admin: {
    label: "Admin",
    description: "Members, settings, the audit log and everything below. Cannot manage owners.",
  },
  developer: {
    label: "Developer",
    description: "API keys, webhooks, destinations, customers and the event log. Reads deposits and balances.",
  },
  operator: {
    label: "Operator",
    description: "Customers, outflows, exceptions and reconciliation. No API keys or webhooks.",
  },
  viewer: { label: "Viewer", description: "Reads deposits, customers and balances. Changes nothing." },
};

export const ROLE_NAMES = Object.keys(ROLE_INFO) as RoleName[];

/** Roles this member may give to someone. Only owners make owners; the API refuses it too. */
export function assignableRoles(mine: RoleName): RoleName[] {
  return mine === "owner" ? ROLE_NAMES : ROLE_NAMES.filter((role) => role !== "owner");
}
