// Permissions and roles (security-architecture.md §2.2–2.3). Every protected route names one
// permission in its contract; a member's role or an API key's permission list decides whether the
// caller holds it. The dashboard reads the same table to show only what a member may do.

/** Every permission, in the order of the permission matrix. */
export const PERMISSIONS = [
  "org:read",
  "org:write",
  "org:enable_mainnet",
  "members:read",
  "members:write",
  "destinations:read",
  "destinations:write",
  "customers:read",
  "customers:write",
  "deposit_addresses:read",
  "deposit_addresses:write",
  "deposits:read",
  "deposits:attribute",
  "outflows:read",
  "outflows:write",
  "balances:read",
  "ledger:read",
  "reconciliation:read",
  "reconciliation:run",
  "exceptions:read",
  "exceptions:write",
  "events:read",
  "webhooks:read",
  "webhooks:write",
  "api_keys:read",
  "api_keys:write",
  "audit:read",
  "indexer:read",
  "indexer:replay",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/** Member roles (the `members.role` column allows exactly these). */
export const ROLES = ["owner", "admin", "developer", "operator", "viewer"] as const;

export type Role = (typeof ROLES)[number];

const READ_OPERATIONS: readonly Permission[] = [
  "org:read",
  "members:read",
  "destinations:read",
  "customers:read",
  "deposit_addresses:read",
  "deposits:read",
  "outflows:read",
  "balances:read",
  "ledger:read",
  "reconciliation:read",
  "exceptions:read",
  "indexer:read",
];

const OPERATE: readonly Permission[] = [
  "customers:write",
  "deposit_addresses:write",
  "deposits:attribute",
  "outflows:write",
  "reconciliation:run",
  "exceptions:write",
  "events:read",
];

const DEVELOP: readonly Permission[] = [
  "destinations:write",
  "customers:write",
  "deposit_addresses:write",
  "events:read",
  "webhooks:read",
  "webhooks:write",
  "api_keys:read",
  "api_keys:write",
];

const ADMINISTER: readonly Permission[] = ["org:write", "members:write", "audit:read"];

/**
 * What each role may do. `indexer:replay` belongs to no role: it is for platform operators only
 * (MVP: the `pnpm db:replay` command). Admins hold `members:write`, but granting or removing the
 * owner role is an object rule enforced by member management (P5-T12).
 */
export const ROLE_PERMISSIONS: Readonly<Record<Role, ReadonlySet<Permission>>> = {
  owner: new Set([...READ_OPERATIONS, ...OPERATE, ...DEVELOP, ...ADMINISTER, "org:enable_mainnet"]),
  admin: new Set([...READ_OPERATIONS, ...OPERATE, ...DEVELOP, ...ADMINISTER]),
  developer: new Set([...READ_OPERATIONS, ...DEVELOP]),
  operator: new Set([...READ_OPERATIONS, ...OPERATE]),
  viewer: new Set(READ_OPERATIONS),
};

/**
 * Permissions an API key may hold. Keys never manage members, keys, the organization or the audit
 * log, and never attribute deposits by hand: those need a person signed in to the dashboard.
 */
export const API_KEY_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>([
  "org:read",
  "destinations:read",
  "destinations:write",
  "customers:read",
  "customers:write",
  "deposit_addresses:read",
  "deposit_addresses:write",
  "deposits:read",
  "outflows:read",
  "outflows:write",
  "balances:read",
  "ledger:read",
  "reconciliation:read",
  "reconciliation:run",
  "exceptions:read",
  "events:read",
  "webhooks:read",
  "webhooks:write",
  "indexer:read",
]);

/** The permission sets offered when a key is created (custom lists are allowed too). */
export const API_KEY_PRESETS = {
  full_access: [...API_KEY_PERMISSIONS],
  read_only: [...API_KEY_PERMISSIONS].filter((permission) => permission.endsWith(":read")),
  deposit_integration: [
    "org:read",
    "customers:read",
    "customers:write",
    "deposit_addresses:read",
    "deposit_addresses:write",
    "deposits:read",
    "balances:read",
    "events:read",
  ],
} as const satisfies Record<string, readonly Permission[]>;

export function isPermission(value: string): value is Permission {
  return (PERMISSIONS as readonly string[]).includes(value);
}

export function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}
