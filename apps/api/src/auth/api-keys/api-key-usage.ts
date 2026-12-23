// `last_used_at` for API keys, updated after the response path and at most once a minute per key
// (security-architecture.md §1.2), so verifying a key never waits for a write and busy keys do not
// write on every request. The database statement also skips the write if another API process set
// it less than a minute ago.
import type { AppDatabase, TenantPrincipal } from "@centrava/db";
import { recordApiKeyUse } from "@centrava/db";
import { type BeforeApplicationShutdown, Inject, Injectable, Logger } from "@nestjs/common";
import { APP_DATABASE } from "../../database/database.module.js";

const INTERVAL_MS = 60_000;
/** Bounds the memory of recently recorded keys; beyond it the oldest entries are forgotten. */
const MAX_TRACKED_KEYS = 10_000;

@Injectable()
export class ApiKeyUsageRecorder implements BeforeApplicationShutdown {
  private readonly logger = new Logger(ApiKeyUsageRecorder.name);
  private readonly lastRecorded = new Map<string, number>();
  private readonly pending = new Set<Promise<void>>();

  constructor(@Inject(APP_DATABASE) private readonly database: AppDatabase) {}

  /** Never throws and never delays the caller; failures are logged. */
  record(tenant: TenantPrincipal, apiKeyId: string, now = Date.now()): void {
    const last = this.lastRecorded.get(apiKeyId);
    if (last !== undefined && now - last < INTERVAL_MS) return;
    this.lastRecorded.delete(apiKeyId);
    this.lastRecorded.set(apiKeyId, now);
    if (this.lastRecorded.size > MAX_TRACKED_KEYS) {
      const oldest = this.lastRecorded.keys().next().value;
      if (oldest !== undefined) this.lastRecorded.delete(oldest);
    }
    const write = this.database
      .tenantTx(tenant, (tx) => recordApiKeyUse(tx, apiKeyId))
      .catch((error: unknown) => {
        this.lastRecorded.delete(apiKeyId);
        this.logger.warn(
          `could not record use of API key ${apiKeyId}: ${error instanceof Error ? error.message : error}`,
        );
      })
      .finally(() => this.pending.delete(write));
    this.pending.add(write);
  }

  /** Lets in-flight writes finish before the database pool closes (in `onApplicationShutdown`). */
  async beforeApplicationShutdown(): Promise<void> {
    await Promise.allSettled([...this.pending]);
  }
}
