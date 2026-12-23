// Stream leases (indexer-and-processing.md §3): exactly one ingester per stream.
//
// A lease is a PostgreSQL session-level advisory lock held on a connection of its own. If the
// process dies or the connection drops, PostgreSQL releases the lock and a standby instance takes
// the stream on its next attempt. "Renewal" is a periodic check on that connection that the lock is
// still held; any failure (connection error, timeout, lock gone) ends the lease at once.
//
// A lease is not a fence by itself: a partitioned instance may learn late that it lost the lock.
// The TX1 cursor update is therefore optimistic (`WHERE cursor IS NOT DISTINCT FROM :expected`),
// so a stale instance can never move a cursor another instance already advanced (P4-T02).
import { createHash } from "node:crypto";
import pg from "pg";

/** A domain-separated 63-bit advisory lock key for `centrava:<name>`. */
export function advisoryLockKey(name: string): bigint {
  const digest = createHash("sha256").update(`centrava:${name}`).digest();
  return digest.readBigUInt64BE(0) & 0x7fff_ffff_ffff_ffffn;
}

/** Domain-separated 63-bit key, so it cannot collide with other advisory locks in the database. */
export function streamLockKey(streamId: string): bigint {
  return advisoryLockKey(`indexer-stream:${streamId}`);
}

export interface StreamLeaseOptions {
  /** Connection URL of the indexer's role (centrava_system). */
  url: string;
  /** Shown in pg_stat_activity. */
  applicationName: string;
  /** How often the lease checks that it still holds the lock. Default 5 s. */
  renewIntervalMs?: number;
  /** Longest a check may take before the lease counts as lost. Default 5 s. */
  checkTimeoutMs?: number;
  /** Called once when the lease ends without `release()`: stop working on the stream at once. */
  onLost?: (reason: string) => void;
}

export class StreamLease {
  readonly streamId: string;
  readonly key: bigint;
  #client: pg.Client;
  #timer: NodeJS.Timeout | undefined;
  #state: "held" | "released" | "lost" = "held";
  #onLost: ((reason: string) => void) | undefined;
  #checking = false;

  private constructor(streamId: string, key: bigint, client: pg.Client, options: StreamLeaseOptions) {
    this.streamId = streamId;
    this.key = key;
    this.#client = client;
    this.#onLost = options.onLost;
    // A broken connection means the lock is gone (PostgreSQL released it with the session).
    client.on("error", (error) => this.#lose(`lease connection failed: ${error.message}`));
    client.on("end", () => this.#lose("lease connection closed"));
    this.#timer = setInterval(() => void this.renew(), options.renewIntervalMs ?? 5_000);
    this.#timer.unref();
  }

  /** Takes the stream if no other session holds it; null when another instance has it. */
  static tryAcquire(streamId: string, options: StreamLeaseOptions): Promise<StreamLease | null> {
    return StreamLease.tryAcquireKey(streamId, streamLockKey(streamId), options);
  }

  /**
   * Takes any named lease (e.g. the one processor per network) with the same guarantees.
   * `label` is what `streamId` reports; `key` should come from `advisoryLockKey`.
   */
  static async tryAcquireKey(label: string, key: bigint, options: StreamLeaseOptions): Promise<StreamLease | null> {
    const timeout = options.checkTimeoutMs ?? 5_000;
    const client = new pg.Client({
      connectionString: options.url,
      application_name: options.applicationName,
      // Detect a dead peer even when no query is running.
      keepAlive: true,
      connectionTimeoutMillis: 10_000,
      query_timeout: timeout,
      statement_timeout: timeout,
    });
    // Until the lease owns the client, a connection error must not crash the process.
    const early = () => undefined;
    client.on("error", early);
    await client.connect();
    try {
      const { rows } = await client.query<{ locked: boolean }>("SELECT pg_try_advisory_lock($1::bigint) AS locked", [
        key.toString(),
      ]);
      if (rows[0]?.locked !== true) {
        await client.end();
        return null;
      }
    } catch (error) {
      await client.end().catch(() => undefined);
      throw error;
    }
    client.off("error", early);
    return new StreamLease(label, key, client, options);
  }

  get held(): boolean {
    return this.#state === "held";
  }

  /** Checks that the lock is still held on the lease connection. Returns false once the lease is lost. */
  async renew(): Promise<boolean> {
    if (this.#state !== "held") return false;
    if (this.#checking) return true; // a slow check is still running; its own timeout decides
    this.#checking = true;
    try {
      const high = Number(this.key >> 32n);
      const low = Number(this.key & 0xffff_ffffn);
      const { rows } = await this.#client.query<{ held: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM pg_locks
           WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND granted
             AND classid = $1::oid AND objid = $2::oid AND objsubid = 1
         ) AS held`,
        [high, low],
      );
      if (rows[0]?.held !== true) this.#lose("the advisory lock is no longer held");
    } catch (error) {
      this.#lose(`lease check failed: ${(error as Error).message}`);
    } finally {
      this.#checking = false;
    }
    return this.#state === "held";
  }

  /** Gives the stream up: unlocks and closes the lease connection. Safe to call more than once. */
  async release(): Promise<void> {
    if (this.#state === "released") return;
    const wasHeld = this.#state === "held";
    this.#state = "released";
    clearInterval(this.#timer);
    if (wasHeld) {
      await this.#client.query("SELECT pg_advisory_unlock($1::bigint)", [this.key.toString()]).catch(() => undefined);
    }
    await this.#client.end().catch(() => undefined);
  }

  #lose(reason: string): void {
    if (this.#state !== "held") return;
    this.#state = "lost";
    clearInterval(this.#timer);
    // Closing the connection makes sure the lock is really gone, even if only the check failed.
    void this.#client.end().catch(() => undefined);
    this.#onLost?.(reason);
  }
}
