// Stage 2, processing (indexer-and-processing.md §2, plan P4-T05). Each pending chain event becomes
// one transaction (TX2):
//
//   claim the oldest pending event (chain order) ... FOR UPDATE SKIP LOCKED
//   decode it (pure, versioned; the decoder is passed in, see EventDecoder)
//   for each registered destination it involves:
//     sender    -> asset on the destination's allow-list (a disabled entry counts) -> outflow
//                  + outflow_detected entry (internal_transfer when the receiver is a destination
//                  of the same tenant that accepts the asset) + outbox outflow.detected
//     receiver  -> asset enabled on the allow-list -> deposit, attributed through the routing ID
//                  (deposit_credit) or unmatched (deposit_suspense + exception) + outbox event
//     otherwise -> unsupported_asset exception, nothing posted
//   mark the event processed / ignored / failed
//   COMMIT
//
// Deposits, outflows, journal entries, exceptions, outbox events and the event's status commit
// together or not at all. Replaying an event is harmless: the unique keys on deposits and outflows
// (one row per event and destination) stop the second attempt before anything is posted.
//
// @centrava/db may not import @centrava/stellar (dependency rules), so the caller passes the
// decoder in; the types below are structurally the same as @centrava/stellar's.
import { DomainError, formatAmount, newUuid, rawAmount, toPublicId, type Uuid } from "@centrava/core";
import {
  buildDepositCredit,
  buildDepositSuspense,
  buildInternalTransfer,
  buildOutflow,
  type JournalEntryDraft,
} from "@centrava/ledger";
import { and, asc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { OUTBOX_API_VERSION } from "../events.js";
import {
  announceException,
  type ExceptionToOpen,
  MAX_SEPARATE_EXCEPTIONS,
  openException,
  openOrCollectException,
} from "../exceptions.js";
import { environmentOf, PLATFORM_ORGANIZATION_ID } from "../indexer/halt.js";
import type { NetworkId } from "../indexer/streams.js";
import { postJournalEntry } from "../ledger.js";
import {
  assets,
  chainEvents,
  depositAddresses,
  deposits,
  destinationAssets,
  destinations,
  journalEntries,
  outboxEvents,
  outflows,
} from "../schema/index.js";
import type { SystemDatabase, TenantPrincipal, Tx } from "../tenant.js";

/** What a payment carried to name its customer (CAP-67 `to_muxed_id`). */
export type MovementRouting =
  | { readonly kind: "u64"; readonly value: bigint }
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "bytes"; readonly hex: string }
  | { readonly kind: "none" };

/** A decoded token movement (the fields of @centrava/stellar's DecodedTokenEvent that TX2 uses). */
export interface TokenMovement {
  readonly decoderVersion: number;
  readonly kind: "transfer" | "mint" | "burn" | "clawback";
  readonly eventId: string;
  readonly ledger: number;
  readonly txHash: string;
  readonly operationIndex: number;
  readonly contractId: string;
  /** Base address; null for a mint. */
  readonly from: string | null;
  /** Base address; null for a burn or clawback. */
  readonly to: string | null;
  /** Raw units, ≥ 1. */
  readonly amount: bigint;
  readonly routing: MovementRouting;
}

export type DecodeOutcome =
  | { readonly status: "ok"; readonly event: TokenMovement }
  | { readonly status: "skip"; readonly reason: string; readonly detail?: string }
  | { readonly status: "error"; readonly reason: string; readonly detail: string };

/** A stored event as the decoder reads it (the shape of @centrava/stellar's RawChainEvent). */
export interface RawStoredEvent {
  readonly eventId: string;
  readonly type: string;
  readonly ledger: number;
  readonly ledgerClosedAt: string;
  readonly txHash: string;
  readonly operationIndex: number;
  readonly contractId: string;
  readonly topicsXdr: readonly string[];
  readonly valueXdr: string;
}

export interface EventDecoder {
  /** Recorded on events that are skipped or fail to decode (decoded movements carry their own). */
  readonly version: number;
  /** Pure and total: never throws for any event content. */
  decode(raw: RawStoredEvent): DecodeOutcome;
}

export interface ProcessorKey {
  readonly network: NetworkId;
  readonly networkEpoch: number;
}

export interface ProcessOptions {
  /** A failing event is retried this many times in all before it is marked failed. Default 5. */
  readonly maxAttempts?: number;
  /** Called after an event that made new deposits is committed, with the time its ledger closed. */
  readonly onDeposits?: (ledgerClosedAt: Date) => void;
}

export type ProcessResult =
  /** No pending event (or every pending one is being processed by someone else). */
  | { readonly status: "idle" }
  | {
      readonly status: "processed";
      readonly eventId: string;
      readonly deposits: number;
      /** Of `deposits`, those that could not be attributed to a customer (posted to suspense). */
      readonly unmatched: number;
      readonly outflows: number;
      /** Rows already present: the event had been processed before (a replay). */
      readonly duplicates: number;
      readonly exceptions: number;
      /** Stored rows that today's decoding contradicts (replay_divergence, nothing posted). */
      readonly divergences: number;
    }
  | { readonly status: "ignored"; readonly eventId: string; readonly reason: string }
  | { readonly status: "failed"; readonly eventId: string; readonly reason: string }
  /** The event threw and stays pending; back off before the next attempt. */
  | { readonly status: "retry"; readonly eventId: string; readonly attempts: number; readonly error: string };

/** The payload schema version of outbox events written here (webhooks.md §3). */
export const DEFAULT_MAX_ATTEMPTS = 5;
const I64_MAX = 9_223_372_036_854_775_807n;
const MAX_ERROR_LENGTH = 1_000;

type EventRow = typeof chainEvents.$inferSelect;
type AssetRow = Pick<typeof assets.$inferSelect, "id" | "contractId" | "code" | "decimals" | "displaySymbol">;
interface DestinationRow {
  readonly id: Uuid;
  readonly orgId: Uuid;
  readonly environment: TenantPrincipal["environment"];
  readonly address: string;
  readonly label: string;
}

interface Tally {
  deposits: number;
  unmatched: number;
  outflows: number;
  duplicates: number;
  exceptions: number;
  divergences: number;
}

const emptyTally = (): Tally => ({
  deposits: 0,
  unmatched: 0,
  outflows: 0,
  duplicates: 0,
  exceptions: 0,
  divergences: 0,
});

/** A deposit or outflow already recorded for the event: a replay compares it with today's decoding. */
interface RecordedMovement {
  readonly kind: "deposit" | "outflow";
  readonly id: string;
  readonly orgId: Uuid;
  readonly environment: TenantPrincipal["environment"];
  readonly destinationId: string;
  readonly assetId: string;
  readonly amount: bigint;
  readonly fromAddress: string | null;
  readonly toAddress: string | null;
  readonly routingKind: string | null;
  readonly routingValue: string | null;
  readonly decoderVersion: number;
  /** The journal entry type it was posted with. */
  readonly entryType: string;
}

/**
 * Processes the oldest pending event of the network epoch in one transaction. An event that throws
 * (a bug, or data the database refuses) is rolled back and counted; after `maxAttempts` it is
 * marked `failed` with a critical `posting_failed` exception, so it never blocks later events.
 * Connection and serialization errors are thrown instead: nothing was counted, retry later.
 */
export async function processNextEvent(
  database: SystemDatabase,
  key: ProcessorKey,
  decoder: EventDecoder,
  options: ProcessOptions = {},
): Promise<ProcessResult> {
  let claimed: EventRow | undefined;
  try {
    const result = await database.systemTx(async (tx): Promise<ProcessResult> => {
      const [row] = await tx
        .select()
        .from(chainEvents)
        .where(
          and(
            eq(chainEvents.network, key.network),
            eq(chainEvents.networkEpoch, key.networkEpoch),
            eq(chainEvents.processingStatus, "pending"),
          ),
        )
        // The processor's queue index (chain_events_pending_idx) in chain order.
        .orderBy(asc(chainEvents.ledger), asc(chainEvents.eventId))
        .limit(1)
        .for("update", { skipLocked: true });
      if (row === undefined) return { status: "idle" } as const;
      claimed = row;
      return processClaimed(tx, row, decoder);
    });
    if (result.status === "processed" && result.deposits > 0 && claimed !== undefined) {
      options.onDeposits?.((claimed as EventRow).ledgerClosedAt);
    }
    return result;
  } catch (error) {
    if (claimed === undefined || isTransient(error)) throw error;
    return recordFailure(database, claimed, error, decoder, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
  }
}

/** What a batch booked, for metrics: new rows only (replayed duplicates are not counted). */
export interface BookedCounts {
  readonly attributedDeposits: number;
  readonly unmatchedDeposits: number;
  readonly divergences: number;
}

export interface ProcessBatchResult {
  readonly processed: number;
  readonly ignored: number;
  readonly failed: number;
  readonly booked: BookedCounts;
  /** Set when the batch stopped at an event that will be retried. */
  readonly retry?: { readonly eventId: string; readonly attempts: number; readonly error: string };
  /** True when the queue was empty at the end. */
  readonly idle: boolean;
}

/** Processes pending events until the queue is empty, an event must be retried, or `maxEvents`. */
export async function processPendingEvents(
  database: SystemDatabase,
  key: ProcessorKey,
  decoder: EventDecoder,
  options: ProcessOptions & { readonly maxEvents?: number; readonly signal?: AbortSignal } = {},
): Promise<ProcessBatchResult> {
  const maxEvents = options.maxEvents ?? 100;
  let processed = 0;
  let ignored = 0;
  let failed = 0;
  const booked = { attributedDeposits: 0, unmatchedDeposits: 0, divergences: 0 };
  const counts = () => ({ processed, ignored, failed, booked: { ...booked } });
  for (let i = 0; i < maxEvents; i++) {
    if (options.signal?.aborted === true) break;
    const result = await processNextEvent(database, key, decoder, options);
    switch (result.status) {
      case "idle":
        return { ...counts(), idle: true };
      case "processed":
        processed++;
        booked.attributedDeposits += result.deposits - result.unmatched;
        booked.unmatchedDeposits += result.unmatched;
        booked.divergences += result.divergences;
        break;
      case "ignored":
        ignored++;
        break;
      case "failed":
        failed++;
        break;
      case "retry":
        return {
          ...counts(),
          retry: { eventId: result.eventId, attempts: result.attempts, error: result.error },
          idle: false,
        };
    }
  }
  return { ...counts(), idle: false };
}

function toRawEvent(row: EventRow): RawStoredEvent {
  return {
    eventId: row.eventId,
    type: row.eventType,
    ledger: row.ledger,
    ledgerClosedAt: row.ledgerClosedAt.toISOString(),
    txHash: row.txHash,
    operationIndex: row.operationIndex,
    contractId: row.contractId,
    topicsXdr: row.topicsXdr,
    valueXdr: row.valueXdr,
  };
}

async function processClaimed(tx: Tx, row: EventRow, decoder: EventDecoder): Promise<ProcessResult> {
  const outcome = decoder.decode(toRawEvent(row));

  // `finish` sets the decoder version in the transaction that records the movements, and a replay
  // keeps it. Without one the event was never finished, so nothing can have been recorded for it.
  const recorded = row.decoderVersion === null ? [] : await loadRecorded(tx, row.id);
  if (outcome.status !== "ok" && recorded.length > 0) {
    // It produced movements before and no longer decodes to one: a person must look.
    const tally = emptyTally();
    const decoded = { status: outcome.status, reason: outcome.reason };
    for (const movement of recorded)
      await reportDivergence(tx, row, movement, decoded, ["decoding"], decoder.version, tally);
    await finish(tx, row, "processed", decoder.version, null);
    return { status: "processed", eventId: row.eventId, ...tally };
  }

  if (outcome.status === "skip") {
    await finish(tx, row, "ignored", decoder.version, null);
    return { status: "ignored", eventId: row.eventId, reason: outcome.reason };
  }

  if (outcome.status === "error") {
    const error = truncate(`${outcome.reason}: ${outcome.detail}`);
    // Anyone can deploy a contract that emits malformed "transfer" events naming our addresses.
    // Such a contract could never create a deposit, so its events are ignored, not escalated:
    // otherwise a fake token could flood the exception queue. A verified asset that we cannot
    // decode is different (a real payment may be hidden): failed, with a critical exception.
    if ((await findVerifiedAsset(tx, row)) === undefined) {
      await finish(tx, row, "ignored", decoder.version, error);
      return { status: "ignored", eventId: row.eventId, reason: `untrusted_contract_${outcome.reason}` };
    }
    await finish(tx, row, "failed", decoder.version, error);
    await openException(tx, {
      orgId: PLATFORM_ORGANIZATION_ID,
      environment: environmentOf(row.network),
      type: "decode_failed",
      severity: "critical",
      title: `${row.network} event ${row.eventId} of a verified asset could not be decoded (${outcome.reason})`,
      details: { ...evidence(row), reason: outcome.reason, detail: truncate(outcome.detail) },
      dedupeKey: `decode_failed:${row.id}`,
    });
    return { status: "failed", eventId: row.eventId, reason: outcome.reason };
  }

  return applyMovement(tx, row, outcome.event, recorded);
}

async function applyMovement(
  tx: Tx,
  row: EventRow,
  movement: TokenMovement,
  recorded: readonly RecordedMovement[],
): Promise<ProcessResult> {
  // The decoder copies these from the stored event; anything else is a bug, never a guess.
  if (
    movement.eventId !== row.eventId ||
    movement.txHash !== row.txHash ||
    movement.ledger !== row.ledger ||
    movement.operationIndex !== row.operationIndex ||
    movement.contractId !== row.contractId
  ) {
    throw new DomainError("invariant_violation", `decoded event does not match stored event ${row.eventId}`);
  }
  const amount = rawAmount(movement.amount);
  if (amount <= 0n) throw new DomainError("invariant_violation", `event ${row.eventId} has a non-positive amount`);

  // The emitting contract must be a verified catalogue asset (derived SAC ID) to count at all.
  const asset = await findVerifiedAsset(tx, row);

  // A replay: what was recorded must still be what the event says. If not, flag it and post nothing.
  if (recorded.length > 0) {
    const tally = emptyTally();
    for (const stored of recorded) {
      const fields = divergentFields(stored, movement, asset?.id);
      if (fields.length > 0) {
        await reportDivergence(
          tx,
          row,
          stored,
          decodedFacts(movement, asset?.id),
          fields,
          movement.decoderVersion,
          tally,
        );
      }
    }
    if (tally.divergences > 0) {
      await finish(tx, row, "processed", movement.decoderVersion, null);
      return { status: "processed", eventId: row.eventId, ...tally };
    }
  }
  /** Nothing (more) to record: ignored, or processed when the event has rows from before. */
  const nothingToRecord = async (reason: string): Promise<ProcessResult> => {
    if (recorded.length === 0) {
      await finish(tx, row, "ignored", movement.decoderVersion, null);
      return { status: "ignored", eventId: row.eventId, reason };
    }
    await finish(tx, row, "processed", movement.decoderVersion, null);
    return { status: "processed", eventId: row.eventId, ...emptyTally(), duplicates: recorded.length };
  };

  // A transfer to oneself moves nothing: no balance changes, so there is nothing to record.
  if (movement.from !== null && movement.from === movement.to) return nothingToRecord("self_transfer");

  const involved = await findInvolved(tx, row, [movement.from, movement.to]);
  const sender = involved.find((d) => d.address === movement.from);
  const receiver = involved.find((d) => d.address === movement.to);
  if (sender === undefined && receiver === undefined) return nothingToRecord("no_destination");

  const allowList = asset === undefined ? new Map<string, boolean>() : await loadAllowList(tx, asset.id, involved);
  // Outflows: any entry counts (a disabled asset can still leave). Deposits: only enabled entries.
  const senderAccepts = sender !== undefined && allowList.has(sender.id);
  const receiverAccepts = receiver !== undefined && allowList.get(receiver.id) === true;
  // On a replay, rows recorded before decide how the transfer is booked, so nothing is posted twice:
  // a recorded outflow keeps its entry type; a recorded deposit means no internal transfer, and a
  // sender registered later gets a plain outflow.
  const recordedOutflow = recorded.find((r) => r.kind === "outflow" && r.destinationId === sender?.id);
  const recordedDeposit = recorded.some((r) => r.kind === "deposit" && r.destinationId === receiver?.id);
  const internal =
    recordedOutflow !== undefined
      ? recordedOutflow.entryType === "internal_transfer"
      : !recordedDeposit &&
        senderAccepts &&
        receiverAccepts &&
        sender.orgId === receiver.orgId &&
        sender.environment === receiver.environment;

  const tally = emptyTally();
  if (sender !== undefined) {
    if (senderAccepts && asset !== undefined) {
      await recordOutflow(tx, row, movement, amount, sender, asset, internal ? receiver : undefined, tally);
    } else {
      await reportUnsupportedAsset(tx, row, movement, sender, "outbound", tally);
    }
  }
  // An internal transfer is recorded once, on the outflow, with both legs in one entry.
  if (receiver !== undefined && !internal) {
    if (receiverAccepts && asset !== undefined) {
      await recordDeposit(tx, row, movement, amount, receiver, asset, tally);
    } else {
      await reportUnsupportedAsset(tx, row, movement, receiver, "inbound", tally);
    }
  }

  await finish(tx, row, "processed", movement.decoderVersion, null);
  return { status: "processed", eventId: row.eventId, ...tally };
}

/** Allow-list entries of the asset on the involved destinations: destination ID → enabled. */
async function loadAllowList(
  tx: Tx,
  assetId: string,
  involved: readonly { readonly id: string }[],
): Promise<Map<string, boolean>> {
  const rows = await tx
    .select({ destinationId: destinationAssets.destinationId, enabled: destinationAssets.enabled })
    .from(destinationAssets)
    .where(
      and(
        eq(destinationAssets.assetId, assetId),
        inArray(
          destinationAssets.destinationId,
          involved.map((d) => d.id),
        ),
      ),
    );
  return new Map(rows.map((r) => [r.destinationId, r.enabled]));
}

type Attribution =
  | { readonly status: "attributed"; readonly addressId: Uuid; readonly customerId: Uuid }
  | {
      readonly status: "unmatched";
      readonly reason: "no_routing_id" | "unknown_routing_id" | "address_disabled" | "unsupported_memo_type";
      readonly addressId: Uuid | null;
    };

/** Finds whose deposit it is from the routing information the payment carried. */
async function attribute(tx: Tx, destinationId: string, routing: MovementRouting): Promise<Attribution> {
  switch (routing.kind) {
    case "none":
      return { status: "unmatched", reason: "no_routing_id", addressId: null };
    case "text":
    case "bytes":
      return { status: "unmatched", reason: "unsupported_memo_type", addressId: null };
    case "u64": {
      // Routing IDs are allocated below 2^63 (ADR-0004); a larger u64 cannot be one of ours.
      if (routing.value < 1n || routing.value > I64_MAX) {
        return { status: "unmatched", reason: "unknown_routing_id", addressId: null };
      }
      const [address] = await tx
        .select({ id: depositAddresses.id, customerId: depositAddresses.customerId, status: depositAddresses.status })
        .from(depositAddresses)
        .where(and(eq(depositAddresses.destinationId, destinationId), eq(depositAddresses.routingId, routing.value)));
      if (address === undefined) return { status: "unmatched", reason: "unknown_routing_id", addressId: null };
      if (address.status !== "active") {
        return { status: "unmatched", reason: "address_disabled", addressId: address.id as Uuid };
      }
      return { status: "attributed", addressId: address.id as Uuid, customerId: address.customerId as Uuid };
    }
  }
}

function routingColumns(routing: MovementRouting): {
  routingKind: MovementRouting["kind"];
  routingValue: string | null;
} {
  switch (routing.kind) {
    case "u64":
      return { routingKind: "u64", routingValue: routing.value.toString() };
    case "text":
      return { routingKind: "text", routingValue: routing.value };
    case "bytes":
      return { routingKind: "bytes", routingValue: routing.hex };
    case "none":
      return { routingKind: "none", routingValue: null };
  }
}

function movementColumns(row: EventRow, movement: TokenMovement, amount: bigint, destination: DestinationRow) {
  return {
    orgId: destination.orgId,
    environment: destination.environment,
    network: row.network,
    networkEpoch: row.networkEpoch,
    destinationId: destination.id,
    chainEventId: row.id,
    txHash: row.txHash,
    operationIndex: row.operationIndex,
    eventIndex: row.eventIndex,
    ledgerSeq: row.ledger,
    ledgerClosedAt: row.ledgerClosedAt,
    amount: rawAmount(amount),
    // On Stellar an event from a closed ledger of a successful transaction is final at once.
    chainStatus: "confirmed" as const,
    postingStatus: "posted" as const,
    decoderVersion: movement.decoderVersion,
  };
}

async function recordDeposit(
  tx: Tx,
  row: EventRow,
  movement: TokenMovement,
  amount: bigint,
  destination: DestinationRow,
  asset: AssetRow,
  tally: Tally,
): Promise<void> {
  const tenant: TenantPrincipal = { orgId: destination.orgId, environment: destination.environment };
  const attribution = await attribute(tx, destination.id, movement.routing);
  const depositId = newUuid();
  const entryId = newUuid();
  const routing = routingColumns(movement.routing);

  // The deposit comes first: a replay stops here. Its journal entry foreign key is checked at commit.
  const inserted = await tx
    .insert(deposits)
    .values({
      id: depositId,
      ...movementColumns(row, movement, amount, destination),
      assetId: asset.id,
      journalEntryId: entryId,
      depositAddressId: attribution.addressId,
      customerId: attribution.status === "attributed" ? attribution.customerId : null,
      fromAddress: movement.from,
      toAddress: destination.address,
      ...routing,
      attributionStatus: attribution.status,
      unmatchedReason: attribution.status === "unmatched" ? attribution.reason : null,
    })
    .onConflictDoNothing()
    .returning({ id: deposits.id, createdAt: deposits.createdAt });
  const deposit = inserted[0];
  if (deposit === undefined) {
    tally.duplicates++;
    return;
  }
  tally.deposits++;
  if (attribution.status === "unmatched") tally.unmatched++;

  const facts = {
    depositId,
    destinationId: destination.id,
    assetId: asset.id as Uuid,
    amount: rawAmount(amount),
    ledgerSeq: row.ledger,
  };
  const draft: JournalEntryDraft =
    attribution.status === "attributed"
      ? buildDepositCredit({ ...facts, customerId: attribution.customerId })
      : buildDepositSuspense(facts);
  await postJournalEntry(tx, tenant, draft, { entryId });

  const object = {
    id: toPublicId("dep", depositId),
    object: "deposit",
    environment: destination.environment,
    status: attribution.status === "attributed" ? "credited" : "unmatched",
    customer: attribution.status === "attributed" ? toPublicId("cus", attribution.customerId) : null,
    destination: toPublicId("dst", destination.id),
    deposit_address: attribution.addressId === null ? null : toPublicId("addr", attribution.addressId),
    asset: assetObject(asset),
    amount: amount.toString(),
    amount_formatted: formatAmount(rawAmount(amount), asset.decimals),
    network: row.network,
    transaction_hash: row.txHash,
    operation_index: row.operationIndex,
    event_index: row.eventIndex,
    ledger: row.ledger,
    ledger_closed_at: row.ledgerClosedAt.toISOString(),
    from: movement.from,
    to: destination.address,
    routing_kind: routing.routingKind,
    routing_value: routing.routingValue,
    attribution_status: attribution.status,
    unmatched_reason: attribution.status === "unmatched" ? attribution.reason : null,
    reconciliation_status: "unreconciled",
    journal_entry: toPublicId("je", entryId),
    created_at: deposit.createdAt.toISOString(),
  };

  if (attribution.status === "attributed") {
    await insertOutbox(tx, tenant, "deposit.credited", depositId, object);
    return;
  }
  await insertOutbox(tx, tenant, "deposit.unmatched", depositId, object);
  const toOpen: ExceptionToOpen = {
    ...tenant,
    type: "unmatched_deposit",
    severity: "warning",
    title: `Deposit of ${object.amount_formatted} ${asset.displaySymbol} to ${destination.label} could not be attributed`,
    details: {
      deposit: object.id,
      destination: object.destination,
      reason: attribution.reason,
      routingKind: routing.routingKind,
      routingValue: routing.routingValue,
      amount: object.amount,
      asset: asset.contractId,
      transactionHash: row.txHash,
      ledger: row.ledger,
    },
    dedupeKey: `unmatched_deposit:${depositId}`,
    subject: { type: "deposit", id: depositId },
  };
  await openOrCollectException(tx, toOpen, {
    destinationId: destination.id,
    title: `More than ${MAX_SEPARATE_EXCEPTIONS} deposits to ${destination.label} could not be attributed; further ones are collected here`,
    depositId,
  });
  tally.exceptions++;
}

async function recordOutflow(
  tx: Tx,
  row: EventRow,
  movement: TokenMovement,
  amount: bigint,
  destination: DestinationRow,
  asset: AssetRow,
  receiver: DestinationRow | undefined,
  tally: Tally,
): Promise<void> {
  const tenant: TenantPrincipal = { orgId: destination.orgId, environment: destination.environment };
  // A mint has no sender, so it can never leave a destination.
  if (movement.kind === "mint") throw new DomainError("invariant_violation", "a mint cannot be an outflow");
  const kind = movement.kind;
  const outflowId = newUuid();
  const entryId = newUuid();
  const inserted = await tx
    .insert(outflows)
    .values({
      id: outflowId,
      ...movementColumns(row, movement, amount, destination),
      assetId: asset.id,
      journalEntryId: entryId,
      kind,
      fromAddress: destination.address,
      toAddress: movement.to,
    })
    .onConflictDoNothing()
    .returning({ id: outflows.id, createdAt: outflows.createdAt });
  const outflow = inserted[0];
  if (outflow === undefined) {
    tally.duplicates++;
    return;
  }
  tally.outflows++;

  const facts = {
    outflowId,
    destinationId: destination.id,
    assetId: asset.id as Uuid,
    amount: rawAmount(amount),
    ledgerSeq: row.ledger,
  };
  const draft =
    receiver === undefined ? buildOutflow(facts) : buildInternalTransfer({ ...facts, toDestinationId: receiver.id });
  await postJournalEntry(tx, tenant, draft, { entryId });

  const object = {
    id: toPublicId("out", outflowId),
    object: "outflow",
    environment: destination.environment,
    kind,
    destination: toPublicId("dst", destination.id),
    /** Set when the tokens went to another destination of the same organization. */
    internal_transfer_to: receiver === undefined ? null : toPublicId("dst", receiver.id),
    classification_status: "unclassified",
    asset: assetObject(asset),
    amount: amount.toString(),
    amount_formatted: formatAmount(rawAmount(amount), asset.decimals),
    network: row.network,
    transaction_hash: row.txHash,
    operation_index: row.operationIndex,
    event_index: row.eventIndex,
    ledger: row.ledger,
    ledger_closed_at: row.ledgerClosedAt.toISOString(),
    from: destination.address,
    to: movement.to,
    reconciliation_status: "unreconciled",
    journal_entry: toPublicId("je", entryId),
    created_at: outflow.createdAt.toISOString(),
  };
  await insertOutbox(tx, tenant, "outflow.detected", outflowId, object);

  // The issuer took tokens back: the business did not act, so a person must look (ledger §6.4).
  if (movement.kind === "clawback") {
    const toOpen: ExceptionToOpen = {
      ...tenant,
      type: "clawback",
      severity: "critical",
      title: `The issuer clawed back ${object.amount_formatted} ${asset.displaySymbol} from ${destination.label}`,
      details: {
        outflow: object.id,
        destination: object.destination,
        amount: object.amount,
        asset: asset.contractId,
        transactionHash: row.txHash,
        ledger: row.ledger,
      },
      dedupeKey: `clawback:${outflowId}`,
      subject: { type: "outflow", id: outflowId },
    };
    const exception = await openException(tx, toOpen);
    await announceException(tx, exception, toOpen);
    tally.exceptions++;
  }
}

/**
 * Tokens of a contract that is not (or, for deposits, no longer) on the destination's allow-list:
 * nothing is posted, the tenant is told. One open exception per destination and contract, so a
 * fake token cannot flood the queue; repeats update its details with the latest event.
 */
async function reportUnsupportedAsset(
  tx: Tx,
  row: EventRow,
  movement: TokenMovement,
  destination: DestinationRow,
  direction: "inbound" | "outbound",
  tally: Tally,
): Promise<void> {
  const tenant: TenantPrincipal = { orgId: destination.orgId, environment: destination.environment };
  const toOpen: ExceptionToOpen = {
    ...tenant,
    type: "unsupported_asset",
    severity: "warning",
    title: `${direction === "inbound" ? "Received" : "Sent"} tokens of a contract that is not allowed on ${destination.label}`,
    details: {
      destination: toPublicId("dst", destination.id),
      direction,
      contractId: row.contractId,
      kind: movement.kind,
      amount: movement.amount.toString(),
      latestEvent: toPublicId("cev", row.id as Uuid),
      latestTransactionHash: row.txHash,
      latestLedger: row.ledger,
    },
    dedupeKey: `unsupported_asset:${destination.id}:${row.contractId}`,
    subject: { type: "chain_event", id: row.id },
  };
  // Anyone can deploy contracts, so many different ones are collected too.
  await openOrCollectException(tx, toOpen, {
    destinationId: destination.id,
    title: `More than ${MAX_SEPARATE_EXCEPTIONS} contracts that are not allowed moved tokens on ${destination.label}; further ones are collected here`,
  });
  tally.exceptions++;
}

function assetObject(asset: AssetRow) {
  return {
    id: toPublicId("ast", asset.id as Uuid),
    symbol: asset.displaySymbol,
    contract_id: asset.contractId,
    decimals: asset.decimals,
  };
}

async function insertOutbox(
  tx: Tx,
  tenant: TenantPrincipal,
  type: string,
  objectId: string,
  object: Record<string, unknown>,
): Promise<void> {
  await tx.insert(outboxEvents).values({
    id: newUuid(),
    ...tenant,
    type,
    // Exactly once per object and type (the third idempotency guard).
    eventKey: `${type}:${objectId}`,
    apiVersion: OUTBOX_API_VERSION,
    payload: { object },
  });
}

/** The deposits and outflows already recorded for an event, with the type of their journal entry. */
async function loadRecorded(tx: Tx, chainEventId: string): Promise<RecordedMovement[]> {
  const columns = (t: typeof deposits | typeof outflows) => ({
    id: t.id,
    orgId: t.orgId,
    environment: t.environment,
    destinationId: t.destinationId,
    assetId: t.assetId,
    amount: t.amount,
    fromAddress: t.fromAddress,
    toAddress: t.toAddress,
    decoderVersion: t.decoderVersion,
    entryType: journalEntries.type,
  });
  const depositRows = await tx
    .select({ ...columns(deposits), routingKind: deposits.routingKind, routingValue: deposits.routingValue })
    .from(deposits)
    .innerJoin(journalEntries, eq(journalEntries.id, deposits.journalEntryId))
    .where(eq(deposits.chainEventId, chainEventId));
  const outflowRows = await tx
    .select(columns(outflows))
    .from(outflows)
    .innerJoin(journalEntries, eq(journalEntries.id, outflows.journalEntryId))
    .where(eq(outflows.chainEventId, chainEventId));
  return [
    ...depositRows.map((r) => ({ ...r, kind: "deposit" as const, orgId: r.orgId as Uuid })),
    ...outflowRows.map((r) => ({
      ...r,
      kind: "outflow" as const,
      orgId: r.orgId as Uuid,
      routingKind: null,
      routingValue: null,
    })),
  ];
}

/**
 * The decoded facts a stored movement contradicts. Attribution is not compared: it depends on the
 * deposit addresses at processing time, and changing it is a person's decision (manual attribution).
 * A different decoder version alone is not a divergence either; different facts are.
 */
function divergentFields(stored: RecordedMovement, movement: TokenMovement, assetId: string | undefined): string[] {
  const fields: string[] = [];
  if (stored.amount !== movement.amount) fields.push("amount");
  if (stored.assetId !== assetId) fields.push("asset");
  if (stored.fromAddress !== movement.from) fields.push("from");
  if (stored.toAddress !== movement.to) fields.push("to");
  if (stored.kind === "deposit") {
    const routing = routingColumns(movement.routing);
    if (stored.routingKind !== routing.routingKind || stored.routingValue !== routing.routingValue) {
      fields.push("routing");
    }
  }
  return fields;
}

function decodedFacts(movement: TokenMovement, assetId: string | undefined) {
  return {
    status: "ok",
    kind: movement.kind,
    amount: movement.amount.toString(),
    asset: assetId ?? null,
    from: movement.from,
    to: movement.to,
    ...routingColumns(movement.routing),
  };
}

/** One critical replay_divergence exception per stored row that today's decoding contradicts. */
async function reportDivergence(
  tx: Tx,
  row: EventRow,
  stored: RecordedMovement,
  decoded: Record<string, unknown>,
  fields: readonly string[],
  decoderVersion: number,
  tally: Tally,
): Promise<void> {
  const tenant: TenantPrincipal = { orgId: stored.orgId, environment: stored.environment };
  const prefix = stored.kind === "deposit" ? "dep" : "out";
  const publicId = toPublicId(prefix, stored.id as Uuid);
  const toOpen: ExceptionToOpen = {
    ...tenant,
    type: "replay_divergence",
    severity: "critical",
    title: `Replaying ${row.network} event ${row.eventId} no longer gives the recorded ${stored.kind} (${fields.join(", ")})`,
    details: {
      [stored.kind]: publicId,
      eventId: row.eventId,
      transactionHash: row.txHash,
      ledger: row.ledger,
      fields: [...fields],
      recorded: {
        amount: stored.amount.toString(),
        asset: stored.assetId,
        from: stored.fromAddress,
        to: stored.toAddress,
        routingKind: stored.routingKind,
        routingValue: stored.routingValue,
        decoderVersion: stored.decoderVersion,
      },
      decoded: { ...decoded, decoderVersion },
    },
    dedupeKey: `replay_divergence:${stored.id}`,
    subject: { type: stored.kind, id: stored.id },
  };
  const exception = await openException(tx, toOpen);
  await announceException(tx, exception, toOpen);
  tally.divergences++;
  tally.exceptions++;
}

/** The verified catalogue asset whose contract emitted the event, if any. */
async function findVerifiedAsset(tx: Tx, row: EventRow): Promise<AssetRow | undefined> {
  const [asset] = await tx
    .select({
      id: assets.id,
      contractId: assets.contractId,
      code: assets.code,
      decimals: assets.decimals,
      displaySymbol: assets.displaySymbol,
    })
    .from(assets)
    .where(
      and(
        eq(assets.network, row.network),
        eq(assets.networkEpoch, row.networkEpoch),
        eq(assets.contractId, row.contractId),
        eq(assets.verified, true),
      ),
    );
  return asset;
}

/** The registered destinations among the parties, counted from their first watched ledger (P4-T04). */
async function findInvolved(tx: Tx, row: EventRow, parties: readonly (string | null)[]): Promise<DestinationRow[]> {
  const rows = await tx
    .select({
      id: destinations.id,
      orgId: destinations.orgId,
      environment: destinations.environment,
      address: destinations.address,
      label: destinations.label,
    })
    .from(destinations)
    .where(
      and(
        eq(destinations.network, row.network),
        eq(destinations.networkEpoch, row.networkEpoch),
        inArray(
          destinations.address,
          parties.filter((address): address is string => address !== null),
        ),
        or(isNull(destinations.watchFromLedger), lte(destinations.watchFromLedger, row.ledger)),
      ),
    );
  return rows as DestinationRow[];
}

async function finish(
  tx: Tx,
  row: EventRow,
  status: "processed" | "ignored" | "failed",
  decoderVersion: number,
  lastError: string | null,
): Promise<void> {
  await tx
    .update(chainEvents)
    .set({
      processingStatus: status,
      decoderVersion,
      processedAt: status === "failed" ? null : sql`now()`,
      lastError,
    })
    .where(eq(chainEvents.id, row.id));
}

/** Counts a failed attempt; the last allowed attempt marks the event failed and escalates. */
async function recordFailure(
  database: SystemDatabase,
  row: EventRow,
  error: unknown,
  decoder: EventDecoder,
  maxAttempts: number,
): Promise<ProcessResult> {
  const message = truncate(describeError(error));
  return database.systemTx(async (tx) => {
    const [counted] = await tx
      .update(chainEvents)
      .set({ attempts: sql`${chainEvents.attempts} + 1`, lastError: message })
      .where(and(eq(chainEvents.id, row.id), eq(chainEvents.processingStatus, "pending")))
      .returning({ attempts: chainEvents.attempts });
    // Someone else finished it meanwhile (another worker, or a replay reset): nothing to count.
    if (counted === undefined) return { status: "retry", eventId: row.eventId, attempts: row.attempts, error: message };
    if (counted.attempts < maxAttempts) {
      return { status: "retry", eventId: row.eventId, attempts: counted.attempts, error: message };
    }
    await tx.update(chainEvents).set({ processingStatus: "failed" }).where(eq(chainEvents.id, row.id));
    await openException(tx, {
      orgId: PLATFORM_ORGANIZATION_ID,
      environment: environmentOf(row.network),
      type: "posting_failed",
      severity: "critical",
      title: `${row.network} event ${row.eventId} failed ${counted.attempts} times and was set aside`,
      details: { ...evidence(row), attempts: counted.attempts, error: message },
      dedupeKey: `posting_failed:${row.id}`,
    });
    await notifyPostingFailed(tx, row, decoder);
    return { status: "failed", eventId: row.eventId, reason: "processing_error" };
  });
}

/**
 * Tells the organizations whose destination the failed event names that a payment is missing from
 * their ledger. The platform exception keeps the technical cause; theirs says only what concerns them.
 * Fake tokens tell nobody: only a verified asset on the destination's allow-list is real value.
 */
async function notifyPostingFailed(tx: Tx, row: EventRow, decoder: EventDecoder): Promise<void> {
  let outcome: DecodeOutcome;
  try {
    outcome = decoder.decode(toRawEvent(row));
  } catch {
    return; // Unreadable, so nobody can be named; the platform exception stands.
  }
  if (outcome.status !== "ok") return;
  const { from, to, amount } = outcome.event;
  const asset = await findVerifiedAsset(tx, row);
  if (asset === undefined) return;
  const involved = await findInvolved(tx, row, [from, to]);
  const allowList = await loadAllowList(tx, asset.id, involved);
  for (const destination of involved) {
    const inbound = destination.address === to;
    const allowed = inbound ? allowList.get(destination.id) === true : allowList.has(destination.id);
    if (!allowed) continue;
    const toOpen: ExceptionToOpen = {
      orgId: destination.orgId,
      environment: destination.environment,
      type: "posting_failed",
      severity: "critical",
      title: `A payment ${inbound ? "to" : "from"} ${destination.label} is not in your ledger yet: Centrava could not process it`,
      details: {
        destination: toPublicId("dst", destination.id),
        direction: inbound ? "inbound" : "outbound",
        amount: amount.toString(),
        asset: asset.contractId,
        network: row.network,
        transactionHash: row.txHash,
        ledger: row.ledger,
      },
      dedupeKey: `posting_failed:${row.id}:${destination.id}`,
      subject: { type: "chain_event", id: row.id },
    };
    await announceException(tx, await openException(tx, toOpen), toOpen);
  }
}

function evidence(row: EventRow) {
  return {
    chainEvent: row.id,
    eventId: row.eventId,
    network: row.network,
    networkEpoch: row.networkEpoch,
    ledger: row.ledger,
    transactionHash: row.txHash,
    contractId: row.contractId,
  };
}

const SQLSTATE = /^[0-9A-Z]{5}$/;
const SOCKET_ERROR = /^E[A-Z]+$/; // ECONNRESET, ECONNREFUSED, ETIMEDOUT, …

/**
 * The PostgreSQL SQLSTATE or socket error code of a (possibly Drizzle-wrapped) error. Other `code`
 * properties (such as a DomainError's) are not database codes and are skipped.
 */
function sqlState(error: unknown): string | undefined {
  for (let current = error, depth = 0; current !== undefined && current !== null && depth < 5; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && (SQLSTATE.test(code) || SOCKET_ERROR.test(code))) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * Errors that say nothing about the event: lost connections (class 08, or a socket error such as
 * ECONNRESET), serialization failures and deadlocks (40), lack of resources (53), shutdown (57P).
 * Everything else counts as an attempt against the event.
 */
export function isTransient(error: unknown): boolean {
  const code = sqlState(error);
  if (code === undefined) return false;
  if (SOCKET_ERROR.test(code)) return true;
  return code.startsWith("08") || code.startsWith("40") || code.startsWith("53") || code.startsWith("57P");
}

function describeError(error: unknown): string {
  if (error instanceof DomainError) return `${error.code}: ${error.message}`;
  const code = sqlState(error);
  const cause = (error as { cause?: { message?: unknown } }).cause;
  const detail = typeof cause?.message === "string" ? cause.message : (error as Error).message;
  return code === undefined ? String(detail) : `${code}: ${String(detail)}`;
}

function truncate(text: string): string {
  return text.length <= MAX_ERROR_LENGTH ? text : `${text.slice(0, MAX_ERROR_LENGTH - 1)}…`;
}
