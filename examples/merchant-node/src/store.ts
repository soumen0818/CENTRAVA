// The shop's own database: its users, the webhooks it has received, and the payments they announced.
import { DatabaseSync } from "node:sqlite";
import type { WebhookEvent } from "@centrava/sdk/webhooks";

export interface User {
  readonly id: string;
  readonly name: string;
  /** Centrava's ID for this user (`cus_…`) and their address (`W…`), once they asked for one. */
  readonly customer: string | null;
  readonly address: string | null;
}

export interface Payment {
  readonly deposit: string;
  /** Text, not a number: it is exact, and only shown. */
  readonly amount: string;
  readonly symbol: string;
  readonly credited_at: string;
}

export interface ReceivedEvent {
  readonly id: string;
  readonly type: string;
  readonly times_received: number;
}

export class Store {
  readonly #db: DatabaseSync;

  constructor(file: string) {
    this.#db = new DatabaseSync(file);
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, customer TEXT UNIQUE, address TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY, type TEXT NOT NULL, times_received INTEGER NOT NULL DEFAULT 1
      ) STRICT;
      CREATE TABLE IF NOT EXISTS payments (
        deposit TEXT PRIMARY KEY, customer TEXT NOT NULL, amount TEXT NOT NULL, symbol TEXT NOT NULL,
        credited_at TEXT NOT NULL
      ) STRICT;
    `);
  }

  addUser(id: string, name: string): void {
    this.#db.prepare("INSERT INTO users (id, name) VALUES (?, ?)").run(id, name);
  }

  saveAddress(userId: string, customer: string, address: string): void {
    this.#db.prepare("UPDATE users SET customer = ?, address = ? WHERE id = ?").run(customer, address, userId);
  }

  user(id: string): User | undefined {
    return this.#db.prepare("SELECT * FROM users WHERE id = ?").get(id) as unknown as User | undefined;
  }

  users(): User[] {
    return this.#db.prepare("SELECT * FROM users ORDER BY rowid DESC").all() as unknown as User[];
  }

  payments(customer: string): Payment[] {
    return this.#db
      .prepare("SELECT deposit, amount, symbol, credited_at FROM payments WHERE customer = ? ORDER BY credited_at DESC")
      .all(customer) as unknown as Payment[];
  }

  events(): ReceivedEvent[] {
    return this.#db.prepare("SELECT * FROM events ORDER BY rowid DESC LIMIT 20").all() as unknown as ReceivedEvent[];
  }

  /**
   * Saves a verified event and does its work, both or neither: after a crash in between, Centrava
   * sends the event again and nothing is lost. An event that was here before only counts as a repeat.
   */
  receive(event: WebhookEvent): "new" | "repeat" {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const { times_received } = this.#db
        .prepare(
          `INSERT INTO events (id, type) VALUES (?, ?)
           ON CONFLICT (id) DO UPDATE SET times_received = times_received + 1
           RETURNING times_received`,
        )
        .get(event.id, event.type) as { times_received: number };
      if (times_received === 1) this.#handle(event);
      this.#db.exec("COMMIT");
      return times_received === 1 ? "new" : "repeat";
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Types this shop does not use, and types added later, are saved and ignored. */
  #handle(event: WebhookEvent): void {
    if (event.type !== "deposit.credited") return;
    const deposit = event.data.object;
    if (deposit.customer === null) return;
    this.#db
      .prepare("INSERT INTO payments VALUES (?, ?, ?, ?, ?) ON CONFLICT (deposit) DO NOTHING")
      .run(deposit.id, deposit.customer, deposit.amount_formatted, deposit.asset.symbol, event.created_at);
  }

  close(): void {
    this.#db.close();
  }
}
