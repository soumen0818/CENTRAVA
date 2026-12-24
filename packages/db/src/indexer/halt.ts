// Halting a stream (plan P4-T03, indexer-and-processing.md §7): when the chain no longer has the
// ledgers a stream needs (retention gap) or is no longer the chain the stream was reading (testnet
// reset), the indexer never skips ahead. It halts the stream and opens a critical platform
// exception, in one transaction, and waits for an operator.
import { toPublicId, type Uuid } from "@centrava/core";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { announceException, appendExceptionEvent, type ExceptionToOpen, openException } from "../exceptions.js";
import { chainEvents, destinations, exceptions, indexerStreams, streamWatches } from "../schema/index.js";
import type { Environment, SystemDatabase, Tx } from "../tenant.js";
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
export function environmentOf(network: StreamKey["network"]): "mainnet" | "testnet" {
  return network === "stellar:mainnet" ? "mainnet" : "testnet";
}

/**
 * Sets the stream's status to `reason` (only if it is still running at `expectedCursor`) and opens a
 * critical `indexer_gap` / `indexer_reset` exception under the platform organization. Reporting the
 * same stream again while its exception is open updates that exception's details instead of opening
 * another (dedupe key per stream and reason). Every organization with a destination on the stream gets
 * a notice of its own in the same transaction.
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
    const exception = await openException(tx, {
      orgId: PLATFORM_ORGANIZATION_ID,
      environment,
      type: EXCEPTION_TYPE[request.reason],
      severity: "critical",
      title: request.title,
      details,
      dedupeKey: `${EXCEPTION_TYPE[request.reason]}:${stream.id}`,
    });
    await notifyAffectedTenants(tx, stream, expectedCursor, request.reason);
    return { halted: true, exceptionId: exception.id, newException: exception.inserted } as const;
  });
}

const noticeKeyPrefix = (reason: HaltReason, streamId: string) => `${EXCEPTION_TYPE[reason]}:${streamId}:`;

/**
 * One exception per organization (and environment) whose destinations the stream reads. It names only
 * their own destinations and what to expect, never the RPC, the stream or other tenants. The key holds
 * the cursor: halting again at the same place is the same notice, a later halt is a new one, and
 * announced. A stream has at most five destinations, so this stays a handful of rows.
 */
async function notifyAffectedTenants(
  tx: Tx,
  stream: StreamKey,
  cursor: string | null,
  reason: HaltReason,
): Promise<void> {
  const watched = await tx
    .select({ id: destinations.id, orgId: destinations.orgId, environment: destinations.environment })
    .from(streamWatches)
    .innerJoin(destinations, eq(destinations.id, streamWatches.destinationId))
    .where(eq(streamWatches.streamId, stream.id))
    .orderBy(asc(destinations.id));
  const [position] = await tx
    .select({ cursorLedger: indexerStreams.cursorLedger })
    .from(indexerStreams)
    .where(eq(indexerStreams.id, stream.id));

  const tenants = new Map<string, { orgId: string; environment: Environment; destinations: string[] }>();
  for (const { id, orgId, environment } of watched) {
    const key = `${orgId}:${environment}`;
    const tenant = tenants.get(key) ?? { orgId, environment, destinations: [] };
    tenant.destinations.push(toPublicId("dst", id as Uuid));
    tenants.set(key, tenant);
  }
  for (const { orgId, environment, destinations: affected } of tenants.values()) {
    const which = affected.length === 1 ? "1 destination" : `${affected.length} destinations`;
    const toOpen: ExceptionToOpen = {
      orgId,
      environment,
      type: EXCEPTION_TYPE[reason],
      severity: "critical",
      title:
        reason === "halted_gap"
          ? `Centrava stopped reading ${stream.network} for ${which}: some ledgers are no longer available, so new payments are not recorded`
          : `Centrava stopped reading ${stream.network} for ${which}: the network was reset, so new payments are not recorded`,
      details: { network: stream.network, destinations: affected, lastLedgerRead: position?.cursorLedger ?? null },
      dedupeKey: `${noticeKeyPrefix(reason, stream.id)}${cursor ?? "start"}`,
    };
    await announceException(tx, await openException(tx, toOpen), toOpen);
  }
}

/**
 * After an operator resumed a stream: the operator's reason goes on the trail of the platform
 * exception, and each organization's notice says that reading started again. Nothing is closed: whether
 * a payment is missing is for a reconciliation to show and a person to decide.
 */
export async function noteStreamResumed(
  tx: Tx,
  streamId: string,
  operator: { readonly id: string; readonly reason: string },
): Promise<void> {
  const platformKey = `${EXCEPTION_TYPE.halted_gap}:${streamId}`;
  const open = await tx
    .select({
      id: exceptions.id,
      orgId: exceptions.orgId,
      environment: exceptions.environment,
    })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.type, EXCEPTION_TYPE.halted_gap),
        inArray(exceptions.status, ["open", "investigating"]),
        sql`(${exceptions.dedupeKey} = ${platformKey} OR starts_with(${exceptions.dedupeKey}, ${noticeKeyPrefix("halted_gap", streamId)}))`,
      ),
    )
    .for("update");
  for (const { id, orgId, environment } of open) {
    const event = { orgId, environment, exceptionId: id, action: "commented", status: null } as const;
    await appendExceptionEvent(
      tx,
      orgId === PLATFORM_ORGANIZATION_ID
        ? { ...event, actorType: "user", actorId: operator.id, note: `Stream resumed: ${operator.reason}` }
        : {
            ...event,
            actorType: "system",
            actorId: null,
            note: "Centrava is reading the network again. Once the indexer is up to date, run a reconciliation to check that no payment is missing, then close this exception.",
          },
    );
  }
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
