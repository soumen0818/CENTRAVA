// The database of Better Auth inside the API: connects as `centrava_auth`, which bypasses row-level
// security but is granted only the identity tables (users, sessions, accounts, verifications,
// two_factors, organizations, members, invitations; migration 0016). Nothing else in the API uses
// it: tenant data is read through `createAppDatabase` and `tenantTx`.
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { createPool, type PoolOptions } from "./pool.js";
import * as schema from "./schema/index.js";

export interface AuthDatabase {
  /** For Better Auth's Drizzle adapter only. */
  readonly drizzle: NodePgDatabase<typeof schema>;
  /** Readiness check (`SELECT 1`). */
  ping(): Promise<void>;
  close(): Promise<void>;
}

export function createAuthDatabase(options: PoolOptions): AuthDatabase {
  const pool = createPool(options);
  return {
    drizzle: drizzle({ client: pool, schema }),
    async ping() {
      await pool.query("select 1");
    },
    close: () => pool.end(),
  };
}
