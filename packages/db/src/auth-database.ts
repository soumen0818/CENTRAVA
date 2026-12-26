// The database of Better Auth inside the API: connects as `centrava_auth`, which bypasses row-level
// security but is granted only the identity tables (users, sessions, accounts, verifications,
// two_factors, organizations, members, invitations; migration 0016). Nothing else in the API uses
// it: tenant data is read through `createAppDatabase` and `tenantTx`.
import { createPool, type PoolOptions, type PoolStats, poolStats } from "./pool.js";
import { type Database, pooledDatabase } from "./pooled-database.js";

export interface AuthDatabase {
  /** For Better Auth's Drizzle adapter only. */
  readonly drizzle: Database;
  /** Readiness check (`SELECT 1`). */
  ping(): Promise<void>;
  poolStats(): PoolStats;
  close(): Promise<void>;
}

export function createAuthDatabase(options: PoolOptions): AuthDatabase {
  const pool = createPool(options);
  return {
    drizzle: pooledDatabase(pool),
    async ping() {
      await pool.query("select 1");
    },
    poolStats: () => poolStats(pool),
    close: () => pool.end(),
  };
}
