// Drizzle on a connection pool, with transactions that survive a lost connection. PostgreSQL may drop
// a connection at any moment (a restart, a failover, a network cut). Drizzle 0.45's own pool
// transaction handles that badly, so this one replaces it (found by the reliability suite, P10-T01):
//
//   - it runs BEGIN before its `try`: when BEGIN fails the connection never goes back to the pool,
//     and after `max` of those every later transaction waits forever;
//   - when the connection is gone, the failing ROLLBACK hides the first error, and what is thrown
//     ("not queryable") has no SQLSTATE, so callers cannot tell it from a mistake in the data.
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type pg from "pg";
import * as schema from "./schema/index.js";

export type Database = NodePgDatabase<typeof schema>;

/**
 * The connection was lost during a transaction: it was rolled back, or, if COMMIT was already sent,
 * its outcome is unknown. SQLSTATE 08006 (connection_failure), so `isTransient` recognizes it.
 */
export class ConnectionLostError extends Error {
  override readonly name = "ConnectionLostError";
  readonly code = "08006";
}

export function pooledDatabase(pool: pg.Pool): Database {
  const database = drizzle({ client: pool, schema });
  const onClient = new WeakMap<pg.PoolClient, Database>();

  const transaction: Database["transaction"] = async (work, config) => {
    const client = await pool.connect();
    let lost: Error | undefined;
    const onError = (error: Error) => {
      lost ??= error;
    };
    client.on("error", onError);
    try {
      let session = onClient.get(client);
      if (session === undefined) {
        session = drizzle({ client, schema });
        onClient.set(client, session);
      }
      return await session.transaction(work, config);
    } catch (error) {
      if (lost === undefined) throw error;
      throw new ConnectionLostError(`database connection lost: ${lost.message}`, { cause: error });
    } finally {
      client.off("error", onError);
      // Only a connection that is outside any transaction may be used again; any other is closed.
      client.release(lost !== undefined || client.getTransactionStatus() !== "I");
    }
  };
  return Object.assign(database, { transaction });
}
