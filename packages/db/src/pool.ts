import pg from "pg";

export interface PoolOptions {
  /** postgres:// connection URL for exactly one database role. */
  url: string;
  /** Shown in pg_stat_activity, e.g. "centrava-api". */
  applicationName: string;
  /** Maximum connections in this process. */
  max?: number;
  /** Server-side limit for one statement, in milliseconds. */
  statementTimeoutMs?: number;
  /** Called when an idle pooled connection fails (for example, the database restarted). */
  onPoolError?: (error: Error) => void;
}

/** How a pool is doing now, for metrics. */
export interface PoolStats {
  readonly max: number;
  /** Open connections: busy and idle. */
  readonly total: number;
  readonly idle: number;
  /** Callers waiting for a connection. */
  readonly waiting: number;
}

export function poolStats(pool: pg.Pool): PoolStats {
  return { max: pool.options.max, total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount };
}

const DEFAULTS = {
  max: 10,
  statementTimeoutMs: 30_000,
  // A transaction left open (a bug, or a crashed request) holds locks; the server ends it.
  idleInTransactionTimeoutMs: 60_000,
  connectionTimeoutMs: 10_000,
};

export function createPool(options: PoolOptions): pg.Pool {
  const pool = new pg.Pool({
    connectionString: options.url,
    application_name: options.applicationName,
    max: options.max ?? DEFAULTS.max,
    statement_timeout: options.statementTimeoutMs ?? DEFAULTS.statementTimeoutMs,
    idle_in_transaction_session_timeout: DEFAULTS.idleInTransactionTimeoutMs,
    connectionTimeoutMillis: DEFAULTS.connectionTimeoutMs,
    // PostgreSQL compiles a query (JIT) when it expects a long one. Under row-level security it often
    // expects far too much, and compiling took 170 ms for balances that need 20 ms (P10-T02).
    options: "-c jit=off",
  });
  // Without a listener, an error on an idle connection would crash the process. pg errors never
  // contain the connection password.
  pool.on(
    "error",
    options.onPoolError ??
      ((error) => {
        console.error(`postgres pool error (${options.applicationName}): ${error.message}`);
      }),
  );
  // The pool listens for errors only on idle connections. One that breaks while a transaction uses it,
  // between two queries, emits an error that nobody would handle, which ends the process. The query
  // or transaction in progress fails on its own, so there is nothing more to do here.
  pool.on("connect", (client) => {
    client.on("error", () => undefined);
  });
  return pool;
}
