// The tenant transaction: the only way the API reaches the database (coding-standards.md §3).
import { AsyncLocalStorage } from "node:async_hooks";
import { DomainError } from "@centrava/core";
import { sql } from "drizzle-orm";
import type { PgTransactionConfig } from "drizzle-orm/pg-core";
import { createPool, type PoolOptions, type PoolStats, poolStats } from "./pool.js";
import { type Database, pooledDatabase } from "./pooled-database.js";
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
  /**
   * Runs `fn` in one tenant transaction that every `tenantTx` call made inside it (for the same
   * principal) joins, as a savepoint, instead of opening its own. Used by the API's idempotency
   * layer, so a request's changes and its stored response commit or roll back together.
   *
   * Inside, `tenantTx` calls must run one after another (not in `Promise.all`): they share one
   * connection. Overlapping calls, another principal, or transaction options are refused. Work
   * started inside but still running after `fn` returns (fire-and-forget) gets its own transaction.
   */
  sharedTenantTx<T>(principal: TenantPrincipal, fn: (tx: Tx) => Promise<T>): Promise<T>;
  /**
   * Runs `fn` once the request's changes are committed: right away outside a shared transaction,
   * or, inside one, after it commits (and never if it rolls back). `sharedTenantTx` resolves only
   * after these callbacks ran. Call it outside any `tenantTx` callback. `fn` should handle its own
   * errors: the change it follows is already committed; if one throws anyway, the others still run
   * and the first error is rethrown.
   */
  afterCommit(fn: () => Promise<void>): Promise<void>;
  /** Readiness check (`SELECT 1`); touches no tenant data. */
  ping(): Promise<void>;
  /** How busy the connection pool is now. */
  poolStats(): PoolStats;
  close(): Promise<void>;
}

/** The transaction a `sharedTenantTx` callback runs in, while it runs. */
interface SharedTransaction {
  readonly tx: Tx;
  readonly principal: TenantPrincipal;
  open: boolean;
  /** A joined `tenantTx` is running (they must not overlap on the one connection). */
  busy: boolean;
  /** Callbacks registered with `afterCommit`, in order. */
  readonly afterCommit: (() => Promise<void>)[];
}

export function createAppDatabase(options: PoolOptions): AppDatabase {
  const pool = createPool(options);
  const db = pooledDatabase(pool);
  // Per database, so a transaction is never joined across two pools.
  const shared = new AsyncLocalStorage<SharedTransaction>();

  const begin = <T>(principal: TenantPrincipal, fn: (tx: Tx) => Promise<T>, config?: PgTransactionConfig) =>
    db.transaction(async (tx) => {
      // `true` = local to this transaction (data-model.md §2). Parameters, never string building.
      await tx.execute(
        sql`select set_config('app.org_id', ${principal.orgId}, true), set_config('app.environment', ${principal.environment}, true)`,
      );
      return fn(tx);
    }, config);

  const join = async <T>(outer: SharedTransaction, principal: TenantPrincipal, fn: (tx: Tx) => Promise<T>) => {
    if (outer.principal.orgId !== principal.orgId || outer.principal.environment !== principal.environment) {
      throw new DomainError("invariant_violation", "tenantTx for another tenant inside a shared transaction");
    }
    if (outer.busy) {
      throw new DomainError("invariant_violation", "overlapping tenantTx calls inside a shared transaction");
    }
    outer.busy = true;
    try {
      // A savepoint: an error inside undoes only this call's work, as a separate transaction would.
      return await outer.tx.transaction(fn);
    } finally {
      outer.busy = false;
    }
  };

  return {
    async tenantTx(principal, fn, config) {
      assertPrincipal(principal);
      const outer = shared.getStore();
      if (outer?.open !== true) return begin(principal, fn, config);
      if (config !== undefined) {
        throw new DomainError("invariant_violation", "transaction options cannot apply inside a shared transaction");
      }
      return join(outer, principal, fn);
    },
    async sharedTenantTx(principal, fn) {
      assertPrincipal(principal);
      if (shared.getStore()?.open === true) {
        throw new DomainError("invariant_violation", "sharedTenantTx inside a shared transaction");
      }
      const callbacks: (() => Promise<void>)[] = [];
      const result = await begin(principal, async (tx) => {
        const state: SharedTransaction = { tx, principal, open: true, busy: false, afterCommit: callbacks };
        try {
          return await shared.run(state, () => fn(tx));
        } finally {
          state.open = false;
        }
      });
      let firstError: unknown;
      let failed = false;
      for (const callback of callbacks) {
        try {
          await callback();
        } catch (error) {
          if (!failed) firstError = error;
          failed = true;
        }
      }
      if (failed) throw firstError;
      return result;
    },
    async afterCommit(fn) {
      const outer = shared.getStore();
      if (outer?.open === true) {
        outer.afterCommit.push(fn);
        return;
      }
      await fn();
    },
    async ping() {
      await pool.query("select 1");
    },
    poolStats: () => poolStats(pool),
    close: () => pool.end(),
  };
}

/** The indexer's and worker's database: connects as `centrava_system`, which bypasses RLS. */
export interface SystemDatabase {
  /** Runs `fn` in one transaction, for processing that spans all tenants (chain events, jobs). */
  systemTx<T>(fn: (tx: Tx) => Promise<T>, config?: PgTransactionConfig): Promise<T>;
  ping(): Promise<void>;
  /** How busy the connection pool is now. */
  poolStats(): PoolStats;
  close(): Promise<void>;
}

export function createSystemDatabase(options: PoolOptions): SystemDatabase {
  const pool = createPool(options);
  const db = pooledDatabase(pool);
  return {
    systemTx: (fn, config) => db.transaction(fn, config),
    async ping() {
      await pool.query("select 1");
    },
    poolStats: () => poolStats(pool),
    close: () => pool.end(),
  };
}
