// Halting a stream (plan P4-T03, indexer-and-processing.md §7): when the chain no longer has the
// ledgers a stream needs (retention gap) or is no longer the chain the stream was reading (testnet
// reset), the indexer never skips ahead. It halts the stream and opens a critical platform
// exception, in one transaction, and waits for an operator.
import { newUuid } from "@centrava/core";
import { and, desc, eq, sql } from "drizzle-orm";
import { chainEvents, exceptionEvents, exceptions, indexerStreams } from "../schema/index.js";
import type { SystemDatabase } from "../tenant.js";
import type { StreamKey } from "./ingest.js";

/**
 * The organization that owns platform-level exceptions (migration 0012). It has no members, and
 * row-level security keeps it invisible to tenants.
 */
export const PLATFORM_ORGANIZATION_ID = "01900000-0000-7000-8000-000000000001";

export type HaltReason = "halted_gap" | "halted_reset";

export interface HaltRequest {
  readonly reason: HaltReason;
  /** One line for people, e.g. "stellar:testnet stream 2 lost ledgers 100–199 (retention gap)". */
  readonly title: string;
  /** Evidence for the operator (ledgers, cursor, RPC origin). Never secrets. */
  readonly details: Readonly<Record<string, string | number | boolean | null>>;
}

export type HaltResult =
  | { readonly halted: true; readonly exceptionId: string; readonly newException: boolean }
  /** The stream was no longer running at the expected cursor: another instance or an operator acted. */
  | { readonly halted: false };

const EXCEPTION_TYPE = { halted_gap: "indexer_gap", halted_reset: "indexer_reset" } as const;

/** Platform exceptions are per environment: mainnet, or testnet for the test and local networks. */
function environmentOf(network: StreamKey["network"]): "mainnet" | "testnet" {
  return network === "stellar:mainnet" ? "mainnet" : "testnet";
}

/**
 * Sets the stream's status to `reason` (only if it is still running at `expectedCursor`) and opens a
 * critical `indexer_gap` / `indexer_reset` exception under the platform organization. Reporting the
 * same stream again while its exception is open updates that exception's details instead of opening
 * another (dedupe key per stream and reason).
 */
export async function haltStream(
  database: SystemDatabase,
  stream: StreamKey,
  expectedCursor: string | null,
  request: HaltRequest,
): Promise<HaltResult> {
  const environment = environmentOf(stream.network);
  return database.systemTx(async (tx) => {
    const halted = await tx
      .update(indexerStreams)
      .set({ status: request.reason, updatedAt: sql`now()` })
      .where(
        and(
          eq(indexerStreams.id, stream.id),
          eq(indexerStreams.status, "running"),
          sql`${indexerStreams.cursor} IS NOT DISTINCT FROM ${expectedCursor}`,
        ),
      )
      .returning({ id: indexerStreams.id });
    if (halted.length !== 1) return { halted: false } as const;

    const details = {
      ...request.details,
      streamId: stream.id,
      network: stream.network,
      networkEpoch: stream.networkEpoch,
      cursor: expectedCursor,
    };
    const [exception] = await tx
      .insert(exceptions)
      .values({
        id: newUuid(),
        orgId: PLATFORM_ORGANIZATION_ID,
        environment,
        type: EXCEPTION_TYPE[request.reason],
        severity: "critical",
        title: request.title,
        details,
        dedupeKey: `${EXCEPTION_TYPE[request.reason]}:${stream.id}`,
      })
      .onConflictDoUpdate({
        target: [exceptions.orgId, exceptions.environment, exceptions.dedupeKey],
        targetWhere: sql`${exceptions.status} IN ('open', 'investigating')`,
        set: { details },
      })
      // xmax is 0 for a freshly inserted row and non-zero for an updated one.
      .returning({ id: exceptions.id, inserted: sql<boolean>`(xmax = 0)` });
    if (exception === undefined) throw new Error("exception upsert returned no row");
    if (exception.inserted) {
      await tx.insert(exceptionEvents).values({
        id: newUuid(),
        orgId: PLATFORM_ORGANIZATION_ID,
        environment,
        exceptionId: exception.id,
        actorType: "system",
        action: "opened",
      });
    }
    return { halted: true, exceptionId: exception.id, newException: exception.inserted } as const;
  });
}

/** The newest event a stream stored: used to check, on resume, that the chain is still the same. */
export async function latestStoredEvent(
  database: SystemDatabase,
  stream: StreamKey,
): Promise<{
  eventId: string;
  ledger: number;
  txHash: string;
  contractId: string;
  eventType: "contract" | "system";
  topicsXdr: string[];
} | null> {
  const [row] = await database.systemTx((tx) =>
    tx
      .select({
        eventId: chainEvents.eventId,
        ledger: chainEvents.ledger,
        txHash: chainEvents.txHash,
        contractId: chainEvents.contractId,
        eventType: chainEvents.eventType,
        topicsXdr: chainEvents.topicsXdr,
      })
      .from(chainEvents)
      // Walks the (network, network_epoch, event_id) unique index backwards.
      .where(
        and(
          eq(chainEvents.network, stream.network),
          eq(chainEvents.networkEpoch, stream.networkEpoch),
          eq(chainEvents.streamId, stream.id),
        ),
      )
      .orderBy(desc(chainEvents.eventId))
      .limit(1),
  );
  return row ?? null;
}
