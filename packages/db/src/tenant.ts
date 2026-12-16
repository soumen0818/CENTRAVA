// The tenant transaction: the only way the API reaches the database (coding-standards.md §3).
import { DomainError } from "@centrava/core";
import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PgTransactionConfig } from "drizzle-orm/pg-core";
import { createPool, type PoolOptions } from "./pool.js";
import * as schema from "./schema/index.js";

export const ENVIRONMENTS = schema.environment.enumValues;
export type Environment = (typeof ENVIRONMENTS)[number];

/**
 * Who the current request acts for. Both values come only from the authenticated principal
 * (session or API key), never from the request body or path (security-architecture.md §2.1).
 */
export interface TenantPrincipal {
  /** Organization UUID (database key, not the public `org_…` ID). */
  readonly orgId: string;
  readonly environment: Environment;
}

export type Database = NodePgDatabase<typeof schema>;
/** A transaction handle: run queries on this inside tenantTx / systemTx callbacks. */
export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function assertPrincipal(principal: TenantPrincipal): void {
  if (!UUID_PATTERN.test(principal.orgId)) {
    throw new DomainError("invariant_violation", "tenant principal has an invalid organization id");
  }
  if (!(ENVIRONMENTS as readonly string[]).includes(principal.environment)) {
    throw new DomainError("invariant_violation", "tenant principal has an invalid environment");
  }
}

/** The API's database: connects as `centrava_app`, every query runs under row-level security. */
export interface AppDatabase {
  /**
   * Runs `fn` in one transaction whose row-level-security context is the principal's
   * organization and environment. The context is transaction-local: it cannot outlive the
   * transaction or leak to another request through the connection pool.
   */
  tenantTx<T>(principal: TenantPrincipal, fn: (tx: Tx) => Promise<T>, config?: PgTransactionConfig): Promise<T>;
  /** Readiness check (`SELECT 1`); touches no tenant data. */
  ping(): Promise<void>;
  close(): Promise<void>;
}

export function createAppDatabase(options: PoolOptions): AppDatabase {
  const pool = createPool(options);
  const db = drizzle({ client: pool, schema });
  return {
    async tenantTx(principal, fn, config) {
      assertPrincipal(principal);
      return db.transaction(async (tx) => {
        // `true` = local to this transaction (data-model.md §2). Parameters, never string building.
        await tx.execute(
          sql`select set_config('app.org_id', ${principal.orgId}, true), set_config('app.environment', ${principal.environment}, true)`,
        );
        return fn(tx);
      }, config);
    },
    async ping() {
      await pool.query("select 1");
    },
    close: () => pool.end(),
  };
}

/** The indexer's and worker's database: connects as `centrava_system`, which bypasses RLS. */
export interface SystemDatabase {
  /** Runs `fn` in one transaction, for processing that spans all tenants (chain events, jobs). */
  systemTx<T>(fn: (tx: Tx) => Promise<T>, config?: PgTransactionConfig): Promise<T>;
  ping(): Promise<void>;
  close(): Promise<void>;
}

export function createSystemDatabase(options: PoolOptions): SystemDatabase {
  const pool = createPool(options);
  const db = drizzle({ client: pool, schema });
  return {
    systemTx: (fn, config) => db.transaction(fn, config),
    async ping() {
      await pool.query("select 1");
    },
    close: () => pool.end(),
  };
}
