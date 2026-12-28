// The dashboard's navigation (ux-and-information-architecture §1–2): grouped sidebar items, each
// with the permission it needs. Items a member cannot use are hidden; the API enforces anyway.
import type { Permission } from "@centrava/schemas";

export const ENVIRONMENTS = ["testnet", "mainnet"] as const;
export type EnvironmentName = (typeof ENVIRONMENTS)[number];

export function isEnvironment(value: string): value is EnvironmentName {
  return (ENVIRONMENTS as readonly string[]).includes(value);
}

export type NavIcon =
  | "overview"
  | "deposits"
  | "customers"
  | "balances"
  | "outflows"
  | "reconciliation"
  | "exceptions"
  | "quick-start"
  | "destinations"
  | "api-keys"
  | "webhooks"
  | "events"
  | "organization"
  | "members"
  | "security"
  | "audit-log";

export interface NavItem {
  /** Path below `/[org]/[env]/`, e.g. `deposits` or `developers/api-keys`. */
  readonly path: string;
  readonly label: string;
  readonly icon: NavIcon;
  /** Hidden unless the member holds it. Undefined: every member. */
  readonly permission?: Permission;
}

export interface NavGroup {
  readonly label: string | null;
  readonly items: readonly NavItem[];
}

export const NAV_GROUPS: readonly NavGroup[] = [
  { label: null, items: [{ path: "overview", label: "Overview", icon: "overview" }] },
  {
    label: "Operations",
    items: [
      { path: "deposits", label: "Deposits", icon: "deposits", permission: "deposits:read" },
      { path: "customers", label: "Customers", icon: "customers", permission: "customers:read" },
      { path: "balances", label: "Balances", icon: "balances", permission: "balances:read" },
      { path: "outflows", label: "Outflows", icon: "outflows", permission: "outflows:read" },
      {
        path: "reconciliation",
        label: "Reconciliation",
        icon: "reconciliation",
        permission: "reconciliation:read",
      },
      { path: "exceptions", label: "Exceptions", icon: "exceptions", permission: "exceptions:read" },
    ],
  },
  {
    label: "Developers",
    items: [
      { path: "developers/quick-start", label: "Quick start", icon: "quick-start" },
      {
        path: "developers/destinations",
        label: "Destinations",
        icon: "destinations",
        permission: "destinations:read",
      },
      { path: "developers/api-keys", label: "API keys", icon: "api-keys", permission: "api_keys:read" },
      { path: "developers/webhooks", label: "Webhooks", icon: "webhooks", permission: "webhooks:read" },
      { path: "developers/events", label: "Event log", icon: "events", permission: "events:read" },
    ],
  },
  {
    label: "Settings",
    items: [
      { path: "settings/organization", label: "Organization", icon: "organization" },
      { path: "settings/members", label: "Members", icon: "members", permission: "members:read" },
      { path: "settings/security", label: "Security", icon: "security" },
      { path: "settings/audit-log", label: "Audit log", icon: "audit-log", permission: "audit:read" },
    ],
  },
];

/** The navigation a member sees: items without the permission removed, then empty groups. */
export function visibleNav(permissions: ReadonlySet<string>): NavGroup[] {
  return NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => item.permission === undefined || permissions.has(item.permission)),
  })).filter((group) => group.items.length > 0);
}

/** Pages with an `[id]` detail view (ux §2): `deposits/dep_…` is a known route. */
const DETAIL_PARENTS = new Set([
  "deposits",
  "customers",
  "outflows",
  "reconciliation",
  "exceptions",
  "developers/destinations",
  "developers/webhooks",
  "developers/events",
]);

/** The nav item a sub-path belongs to (itself or its detail page), or undefined if unknown. */
export function findNavItem(subPath: string): NavItem | undefined {
  const all = NAV_GROUPS.flatMap((g) => g.items);
  const exact = all.find((item) => item.path === subPath);
  if (exact) return exact;
  const parent = subPath.slice(0, subPath.lastIndexOf("/"));
  const child = subPath.slice(subPath.lastIndexOf("/") + 1);
  if (DETAIL_PARENTS.has(parent) && /^[a-z]{2,4}_[0-9a-z]{26}$/.test(child)) {
    return all.find((item) => item.path === parent);
  }
  return undefined;
}

export function shellPath(org: string, environment: EnvironmentName, subPath = "overview"): string {
  return `/${encodeURIComponent(org)}/${environment}/${subPath}`;
}

/**
 * The same page in another environment: `/acme/testnet/deposits?status=x` → `/acme/mainnet/deposits`.
 * Detail pages go to their list (an ID never exists in both environments); filters are dropped.
 */
export function switchEnvironmentPath(pathname: string, target: EnvironmentName): string {
  const [, org = "", , ...rest] = pathname.split("/");
  const subPath = rest.join("/");
  const item = findNavItem(subPath);
  return shellPath(decodeURIComponent(org), target, item?.path ?? "overview");
}

/** The documentation on this site. Another Next.js app answers there: link with `SiteLink`, not `Link`. */
export const DOCS_PATH = "/docs";

/** The dashboard's front door: the first organization, or creating one. `/` is the public website. */
export const DASHBOARD_PATH = "/dashboard";

/**
 * Pages with a theme switcher: the dashboard and the component gallery. Everywhere else (the website,
 * sign-in, setup of a new organization) the theme follows the system.
 */
export const THEME_CHOICE_PATHS = /^\/(?:[^/]+\/(?:testnet|mainnet)|dev)(?:\/|$)/;

/** Where a sign-in may send the browser back to: same-origin paths only (no open redirect). */
export function safeNextPath(value: string | null | undefined): string {
  if (!value?.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return DASHBOARD_PATH;
  try {
    const url = new URL(value, "https://dashboard.invalid");
    // `/.//evil.example` is on our origin, but its tidied path is `//evil.example`: another site.
    if (url.origin !== "https://dashboard.invalid" || url.pathname.startsWith("//")) return DASHBOARD_PATH;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return DASHBOARD_PATH;
  }
}
