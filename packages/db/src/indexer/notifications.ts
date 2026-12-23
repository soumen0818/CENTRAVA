// Wake-ups for the processor: TX1 runs `pg_notify('chain_events', stream id)` when it commits new
// events (P4-T02), and this listener turns those notifications into calls. A notification is only
// a hint to look now: the processor also polls, so a lost notification or a dropped listener costs
// at most one poll interval, never an event.
import pg from "pg";

export interface NotificationListenerOptions {
  /** Connection URL of the indexer role (centrava_system). */
  readonly url: string;
  /** Shown in pg_stat_activity. */
  readonly applicationName: string;
  readonly channel: string;
  /** Called for every notification on the channel, with its payload. */
  readonly onNotify: (payload: string | undefined) => void;
  /** Called once when the connection fails or closes without `close()`. */
  readonly onClosed?: (reason: string) => void;
}

export class NotificationListener {
  #client: pg.Client;
  #closed = false;

  private constructor(client: pg.Client, options: NotificationListenerOptions) {
    this.#client = client;
    client.on("notification", (message) => {
      if (message.channel === options.channel) options.onNotify(message.payload);
    });
    const lost = (reason: string) => {
      if (this.#closed) return;
      this.#closed = true;
      void client.end().catch(() => undefined);
      options.onClosed?.(reason);
    };
    client.on("error", (error) => lost(`listener connection failed: ${error.message}`));
    client.on("end", () => lost("listener connection closed"));
  }

  /** Connects and runs LISTEN; throws when the database cannot be reached. */
  static async connect(options: NotificationListenerOptions): Promise<NotificationListener> {
    const client = new pg.Client({
      connectionString: options.url,
      application_name: options.applicationName,
      keepAlive: true,
      connectionTimeoutMillis: 10_000,
    });
    const early = () => undefined;
    client.on("error", early);
    await client.connect();
    try {
      await client.query(`LISTEN ${client.escapeIdentifier(options.channel)}`);
    } catch (error) {
      await client.end().catch(() => undefined);
      throw error;
    }
    client.off("error", early);
    return new NotificationListener(client, options);
  }

  get open(): boolean {
    return !this.#closed;
  }

  /** Stops listening. Safe to call more than once. */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    await this.#client.end().catch(() => undefined);
  }
}
