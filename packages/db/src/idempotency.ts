// Idempotency keys for the API (P5-T05, api-guidelines.md §8), run inside the request's shared
// tenant transaction (`sharedTenantTx`) as centrava_app; row-level security scopes every statement
// to the principal's organization and environment.
//
// The row is written and completed in the same transaction as the request's own changes, so other
// transactions only ever see completed keys: a crash rolls back both, and no key is left "in
// progress". Concurrent requests with the same key are told apart by a transaction-level advisory
// lock, so the second one is refused at once instead of waiting for the first.
import { sql } from "drizzle-orm";
import { advisoryLockKey } from "./indexer/stream-lease.js";
import type { TenantPrincipal, Tx } from "./tenant.js";

export interface IdempotentRequest {
  key: string;
  /** SHA-256 of the request (32 bytes). */
  fingerprint: Uint8Array;
  method: string;
  path: string;
}

export type IdempotencyClaim =
  /** First use (or the previous use has expired): run the request, then `completeIdempotencyKey`. */
  | { state: "claimed" }
  /** Seen within 24 hours. */
  | {
      state: "seen";
      fingerprint: Uint8Array;
      completed: boolean;
      responseStatus: number | null;
      responseBody: unknown;
    };

/**
 * Takes the key's lock for the rest of the transaction. False means another transaction holds it:
 * a request with the same key is still running.
 */
export async function lockIdempotencyKey(tx: Tx, principal: TenantPrincipal, key: string): Promise<boolean> {
  const lock = advisoryLockKey(`idempotency:${principal.orgId}:${principal.environment}:${key}`);
  const result = await tx.execute<{ locked: boolean }>(sql`select pg_try_advisory_xact_lock(${lock}) as locked`);
  return result.rows[0]?.locked === true;
}

/** Records the key for this request, unless it is already in use. Call with the key's lock held. */
export async function claimIdempotencyKey(
  tx: Tx,
  principal: TenantPrincipal,
  request: IdempotentRequest,
): Promise<IdempotencyClaim> {
  const fingerprint = Buffer.from(request.fingerprint);
  const claimed = await tx.execute(sql`
    insert into idempotency_keys (org_id, environment, key, request_fingerprint, method, path)
    values (${principal.orgId}, ${principal.environment}, ${request.key}, ${fingerprint}, ${request.method}, ${request.path})
    on conflict on constraint idempotency_keys_pk do update set
      request_fingerprint = excluded.request_fingerprint,
      method = excluded.method,
      path = excluded.path,
      status = 'in_progress',
      response_status = null,
      response_body = null,
      created_at = now(),
      expires_at = now() + interval '24 hours'
    where idempotency_keys.expires_at <= now()
    returning 1`);
  if (claimed.rows.length === 1) return { state: "claimed" };

  const existing = await tx.execute<{
    request_fingerprint: Buffer;
    status: "in_progress" | "completed";
    response_status: number | null;
    response_body: unknown;
  }>(sql`
    select request_fingerprint, status, response_status, response_body
    from idempotency_keys where key = ${request.key}`);
  const row = existing.rows[0];
  if (row === undefined) throw new Error("idempotency key neither inserted nor found");
  return {
    state: "seen",
    fingerprint: new Uint8Array(row.request_fingerprint),
    completed: row.status === "completed",
    responseStatus: row.response_status,
    responseBody: row.response_body,
  };
}

/** Stores the response of a claimed key (`body` undefined for 204 is stored as JSON null). */
export async function completeIdempotencyKey(tx: Tx, key: string, status: number, body: unknown): Promise<void> {
  const json = JSON.stringify(body ?? null);
  const updated = await tx.execute(sql`
    update idempotency_keys
    set status = 'completed', response_status = ${status}, response_body = ${json}::jsonb
    where key = ${key} and status = 'in_progress'`);
  if (updated.rowCount !== 1) throw new Error("idempotency key was not claimed in this transaction");
}
