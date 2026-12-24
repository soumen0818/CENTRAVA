// Resuming a stopped stream (indexer-and-processing §7, operator runbook): a platform operator sets
// a halted or paused stream back to `running`, with a reason, after dealing with the cause. The
// supervisor leases it again within one tick. The cursor never moves here: a gap that is still
// there halts the stream again, so resuming can never skip ledgers. A reset is refused: the old
// chain is gone, and the network needs a new epoch instead (stellar-integration §9).
import { DomainError, newUuid, type Uuid } from "@centrava/core";
import { and, eq, isNull } from "drizzle-orm";
import { auditLogs, indexerStreams } from "../schema/index.js";
import type { SystemDatabase } from "../tenant.js";
import { environmentOf, noteStreamResumed, PLATFORM_ORGANIZATION_ID } from "./halt.js";
import type { NetworkId } from "./streams.js";

const RESUMABLE = new Set(["halted_gap", "halted_error", "paused"]);

export interface ResumeRequest {
  readonly network: NetworkId;
  readonly networkEpoch: number;
  readonly destinationGroup: number;
  /** The platform operator (a user ID), as for replays. */
  readonly requestedBy: Uuid;
  /** Who that is, for the audit log (e.g. an email). */
  readonly actorLabel: string;
  readonly reason: string;
}

export interface ResumeResult {
  readonly streamId: string;
  readonly previousStatus: string;
  readonly cursorLedger: number | null;
}

/**
 * Sets the live stream back to `running` writes `indexer.stream_resumed` and notes it on the gap's
 * exceptions, in one transaction.
 */
export async function resumeStream(database: SystemDatabase, request: ResumeRequest): Promise<ResumeResult> {
  const invalid = (reason: string, message: string): never => {
    throw new DomainError("validation_failed", message, { details: { reason } });
  };
  if (!/\S/.test(request.reason)) invalid("reason_required", "resuming a stream needs a reason");
  const actorLabel = request.actorLabel.trim();
  if (actorLabel.length === 0 || actorLabel.length > 255)
    invalid("invalid_actor", "actorLabel must be 1–255 characters");

  return database.systemTx(async (tx) => {
    const [stream] = await tx
      .select({ id: indexerStreams.id, status: indexerStreams.status, cursorLedger: indexerStreams.cursorLedger })
      .from(indexerStreams)
      .where(
        and(
          eq(indexerStreams.network, request.network),
          eq(indexerStreams.networkEpoch, request.networkEpoch),
          eq(indexerStreams.destinationGroup, request.destinationGroup),
          isNull(indexerStreams.rangeStart),
        ),
      )
      .for("update");
    if (stream === undefined) {
      return invalid(
        "stream_not_found",
        `no live stream ${request.destinationGroup} on ${request.network} epoch ${request.networkEpoch}`,
      );
    }
    if (stream.status === "halted_reset") {
      return invalid(
        "reset_needs_new_epoch",
        "a reset stream is not resumed: start a new network epoch (stellar-integration §9)",
      );
    }
    if (!RESUMABLE.has(stream.status)) invalid("not_stopped", `the stream is ${stream.status}, not halted or paused`);

    await tx.update(indexerStreams).set({ status: "running" }).where(eq(indexerStreams.id, stream.id));
    await noteStreamResumed(tx, stream.id, { id: request.requestedBy, reason: request.reason });
    await tx.insert(auditLogs).values({
      id: newUuid(),
      orgId: PLATFORM_ORGANIZATION_ID,
      environment: environmentOf(request.network),
      actorType: "user",
      actorId: request.requestedBy,
      actorLabel,
      action: "indexer.stream_resumed",
      targetType: "indexer_stream",
      targetId: stream.id,
      metadata: {
        network: request.network,
        networkEpoch: request.networkEpoch,
        destinationGroup: request.destinationGroup,
        previousStatus: stream.status,
        cursorLedger: stream.cursorLedger,
        reason: request.reason,
      },
    });
    return { streamId: stream.id, previousStatus: stream.status, cursorLedger: stream.cursorLedger };
  });
}
