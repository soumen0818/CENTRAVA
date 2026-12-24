// Replays (indexer-and-processing.md §5, plan P4-T07). A replay puts stored events of a ledger range
// back to `pending`, so the processor processes them again. Nothing is fetched from the RPC again.
//
// Replaying is safe by construction: the unique keys on deposits and outflows stop a second posting,
// and a stored deposit or outflow that today's decoding contradicts opens a `replay_divergence`
// exception instead of changing the ledger (process-event.ts). A replay also records what was
// missed, e.g. the side of a transfer whose destination was registered after the event was
// first processed.
//
// Every replay is requested first (a `replay_requests` row plus an audit log entry, in one
// transaction), then carried out by the network's processor (`runPendingReplays`).
import { DomainError, newUuid, toPublicId, type Uuid } from "@centrava/core";
import { and, asc, between, eq, ne, sql } from "drizzle-orm";
import { environmentOf, PLATFORM_ORGANIZATION_ID } from "../indexer/halt.js";
import type { NetworkId } from "../indexer/streams.js";
import { auditLogs, chainEvents, destinations, replayRequests } from "../schema/index.js";
import type { SystemDatabase } from "../tenant.js";
import type { ProcessorKey } from "./process-event.js";

/** The widest range one request may cover: about 29 days of 5-second ledgers. */
export const MAX_REPLAY_LEDGERS = 500_000;

export interface ReplayRequest {
  readonly network: NetworkId;
  readonly networkEpoch: number;
  readonly ledgerFrom: number;
  readonly ledgerTo: number;
  /** Only events naming this destination; omit for every event of the network epoch. */
  readonly destinationId?: string;
  /** The platform operator asking (a user ID; `indexer:replay` permission, security-architecture). */
  readonly requestedBy: Uuid;
  /** Who that is, for the audit log (e.g. an email); kept even if the user is deleted later. */
  readonly actorLabel: string;
  readonly reason: string;
}

/** Records a replay request and its audit log entry. Returns the request ID. */
export async function requestReplay(database: SystemDatabase, request: ReplayRequest): Promise<string> {
  const invalid = (reason: string, message: string): never => {
    throw new DomainError("validation_failed", message, { details: { reason } });
  };
  for (const ledger of [request.ledgerFrom, request.ledgerTo]) {
    if (!Number.isInteger(ledger) || ledger < 1 || ledger > 2_147_483_647) {
      invalid("invalid_ledger", "ledgers must be integers from 1 to 2^31−1");
    }
  }
  if (request.ledgerFrom > request.ledgerTo) invalid("invalid_range", "ledgerFrom must not be after ledgerTo");
  if (request.ledgerTo - request.ledgerFrom + 1 > MAX_REPLAY_LEDGERS) {
    invalid("range_too_large", `a replay covers at most ${MAX_REPLAY_LEDGERS} ledgers; split the range`);
  }
  if (!/\S/.test(request.reason)) invalid("reason_required", "a replay needs a reason");
  const actorLabel = request.actorLabel.trim();
  if (actorLabel.length === 0 || actorLabel.length > 255)
    invalid("invalid_actor", "actorLabel must be 1–255 characters");

  const id = newUuid();
  await database.systemTx(async (tx) => {
    await tx.insert(replayRequests).values({
      id,
      network: request.network,
      networkEpoch: request.networkEpoch,
      ledgerFrom: request.ledgerFrom,
      ledgerTo: request.ledgerTo,
      destinationId: request.destinationId ?? null,
      requestedBy: request.requestedBy,
      reason: request.reason,
    });
    await tx.insert(auditLogs).values({
      id: newUuid(),
      orgId: PLATFORM_ORGANIZATION_ID,
      environment: environmentOf(request.network),
      actorType: "user",
      actorId: request.requestedBy,
      actorLabel,
      action: "indexer.replay_requested",
      targetType: "replay_request",
      targetId: id,
      metadata: {
        network: request.network,
        networkEpoch: request.networkEpoch,
        ledgerFrom: request.ledgerFrom,
        ledgerTo: request.ledgerTo,
        // Public ID: audit metadata is shown by the API as it is stored.
        destination: request.destinationId === undefined ? null : toPublicId("dst", request.destinationId as Uuid),
        reason: request.reason,
      },
    });
  });
  return id;
}

export interface ReplayRun {
  readonly requestId: string;
  /** Events put back to pending. */
  readonly affected: number;
}

/**
 * Carries out the network epoch's pending replay requests, oldest first, each in one transaction:
 * the matching stored events go back to `pending` (attempts and errors cleared) and the request is
 * `completed` with the number of events. A destination replay matches the events that name the
 * destination in a topic; `addressTopic` gives that topic's XDR (from @centrava/stellar).
 * Processing them is then ordinary processing.
 */
export async function runPendingReplays(
  database: SystemDatabase,
  key: ProcessorKey,
  addressTopic: (address: string) => string,
): Promise<ReplayRun[]> {
  const runs: ReplayRun[] = [];
  for (;;) {
    const run = await database.systemTx(async (tx) => {
      const [request] = await tx
        .select()
        .from(replayRequests)
        .where(
          and(
            eq(replayRequests.network, key.network),
            eq(replayRequests.networkEpoch, key.networkEpoch),
            eq(replayRequests.status, "pending"),
          ),
        )
        .orderBy(asc(replayRequests.createdAt), asc(replayRequests.id))
        .limit(1)
        .for("update", { skipLocked: true });
      if (request === undefined) return null;

      let topic: string | undefined;
      if (request.destinationId !== null) {
        const [destination] = await tx
          .select({ address: destinations.address })
          .from(destinations)
          .where(eq(destinations.id, request.destinationId));
        if (destination === undefined) throw new Error(`replay ${request.id}: destination not found`);
        topic = addressTopic(destination.address);
      }

      const reset = await tx
        .update(chainEvents)
        .set({ processingStatus: "pending", attempts: 0, lastError: null })
        .where(
          and(
            eq(chainEvents.network, request.network),
            eq(chainEvents.networkEpoch, request.networkEpoch),
            between(chainEvents.ledger, request.ledgerFrom, request.ledgerTo),
            ne(chainEvents.processingStatus, "pending"),
            topic === undefined ? undefined : sql`${topic} = ANY(${chainEvents.topicsXdr})`,
          ),
        )
        .returning({ id: chainEvents.id });
      await tx
        .update(replayRequests)
        .set({ status: "completed", completedAt: sql`now()`, affectedCount: reset.length })
        .where(eq(replayRequests.id, request.id));
      return { requestId: request.id, affected: reset.length };
    });
    if (run === null) return runs;
    runs.push(run);
  }
}
