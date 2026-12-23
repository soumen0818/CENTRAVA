import { describe, expect, it } from "vitest";
import {
  API_KEY_PERMISSIONS,
  API_KEY_PRESETS,
  PERMISSIONS,
  type Permission,
  ROLE_PERMISSIONS,
  ROLES,
} from "./permissions.js";

// The permission matrix of security-architecture.md §2.3, written out row by row: owner, admin,
// developer, operator, viewer, API key. A change here must be a change to that table too.
const MATRIX: Record<Permission, string> = {
  "org:read": "OADPVK",
  "org:write": "OA----",
  "org:enable_mainnet": "O-----",
  "members:read": "OADPV-",
  "members:write": "OA----",
  "destinations:read": "OADPVK",
  "destinations:write": "OAD--K",
  "customers:read": "OADPVK",
  "customers:write": "OADP-K",
  "deposit_addresses:read": "OADPVK",
  "deposit_addresses:write": "OADP-K",
  "deposits:read": "OADPVK",
  "deposits:attribute": "OA-P--",
  "outflows:read": "OADPVK",
  "outflows:write": "OA-P-K",
  "balances:read": "OADPVK",
  "ledger:read": "OADPVK",
  "reconciliation:read": "OADPVK",
  "reconciliation:run": "OA-P-K",
  "exceptions:read": "OADPVK",
  "exceptions:write": "OA-P--",
  "events:read": "OADP-K",
  "webhooks:read": "OAD--K",
  "webhooks:write": "OAD--K",
  "api_keys:read": "OAD---",
  "api_keys:write": "OAD---",
  "audit:read": "OA----",
  "indexer:read": "OADPVK",
  "indexer:replay": "------",
};

describe("permission matrix", () => {
  it("lists every permission once", () => {
    expect(new Set(PERMISSIONS).size).toBe(PERMISSIONS.length);
    expect(Object.keys(MATRIX).sort()).toEqual([...PERMISSIONS].sort());
  });

  it("gives each role and API keys exactly the documented permissions", () => {
    for (const permission of PERMISSIONS) {
      const row = MATRIX[permission];
      ROLES.forEach((role, i) => {
        expect(ROLE_PERMISSIONS[role].has(permission), `${role} ${permission}`).toBe(row[i] !== "-");
      });
      expect(API_KEY_PERMISSIONS.has(permission), `API key ${permission}`).toBe(row[5] === "K");
    }
  });

  it("offers only grantable permissions in the key presets", () => {
    for (const preset of Object.values(API_KEY_PRESETS)) {
      for (const permission of preset) expect(API_KEY_PERMISSIONS.has(permission)).toBe(true);
    }
    expect(API_KEY_PRESETS.read_only.every((permission) => permission.endsWith(":read"))).toBe(true);
  });
});
