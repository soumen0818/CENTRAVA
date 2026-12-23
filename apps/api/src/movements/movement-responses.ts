// Turns deposit and outflow records into API objects (P5-T10), with `expand[]` (api-guidelines.md §6):
// an expanded field carries the related object instead of its ID. Everything an expansion needs is
// loaded for the whole page at once, in the same transaction, so a page costs a fixed number of
// queries whatever its size.
import { toPublicId, type Uuid } from "@centrava/core";
import {
  type CustomerRecord,
  type DepositRecord,
  depositStatus,
  type JournalEntryRecord,
  loadCustomers,
  loadJournalEntries,
  loadMovementEvidence,
  type MovementEvidence,
  type OutflowRecord,
  type Tx,
} from "@centrava/db";
import type { getDeposit, getOutflow, Permission, RouteOutput } from "@centrava/schemas";
import type { Principal } from "../auth/principal.js";
import { toCustomerResponse } from "../customers/customers.service.js";
import { ApiError } from "../http/api-error.js";
import { money, toAssetRef, toJournalEntryResponse } from "../ledger/ledger-responses.js";

export type DepositResponse = RouteOutput<typeof getDeposit>;
export type OutflowResponse = RouteOutput<typeof getOutflow>;
export type Expansion = "customer" | "journal_entry" | "evidence";

/** An expansion shows another resource, so it needs that resource's read permission too. */
const EXPANSION_PERMISSIONS: Partial<Record<Expansion, Permission>> = {
  customer: "customers:read",
  journal_entry: "ledger:read",
};

/** The expansions asked for, after checking the principal may read what they show. */
export function expansions(principal: Principal, requested: readonly Expansion[] | undefined): ReadonlySet<Expansion> {
  const wanted = new Set(requested ?? []);
  for (const expansion of wanted) {
    const permission = EXPANSION_PERMISSIONS[expansion];
    if (permission !== undefined && !principal.permissions.has(permission)) {
      throw new ApiError(
        "permission_denied",
        `expand[]=${expansion} needs the \`${permission}\` permission, which you do not have.`,
      );
    }
  }
  return wanted;
}

/** Explorer links for the public networks; a local network has none. */
function explorerUrl(network: DepositRecord["network"], txHash: string): string | null {
  switch (network) {
    case "stellar:testnet":
      return `https://stellar.expert/explorer/testnet/tx/${txHash}`;
    case "stellar:mainnet":
      return `https://stellar.expert/explorer/public/tx/${txHash}`;
    case "stellar:local":
      return null;
  }
}

interface Related {
  customers: Map<string, CustomerRecord>;
  entries: Map<string, JournalEntryRecord>;
  evidence: Map<string, MovementEvidence>;
}

/** Loads what the expansions need for a page of deposits or outflows. */
export async function loadRelated(
  tx: Tx,
  records: readonly (DepositRecord | OutflowRecord)[],
  expand: ReadonlySet<Expansion>,
): Promise<Related> {
  const present = <T>(values: (T | null)[]) => values.filter((value): value is T => value !== null);
  return {
    customers: expand.has("customer")
      ? await loadCustomers(tx, present(records.map((r) => ("customerId" in r ? r.customerId : null))))
      : new Map(),
    entries: expand.has("journal_entry")
      ? await loadJournalEntries(tx, present(records.map((r) => r.journalEntryId)))
      : new Map(),
    evidence: expand.has("evidence")
      ? await loadMovementEvidence(
          tx,
          records.map((r) => r.chainEventId),
        )
      : new Map(),
  };
}

function journalEntryField(record: DepositRecord | OutflowRecord, related: Related, expand: ReadonlySet<Expansion>) {
  if (record.journalEntryId === null) return null;
  if (!expand.has("journal_entry")) return toPublicId("je", record.journalEntryId as Uuid);
  const entry = related.entries.get(record.journalEntryId);
  if (entry === undefined) throw new Error(`journal entry ${record.journalEntryId} is missing`);
  return toJournalEntryResponse(entry);
}

function evidenceField(record: DepositRecord | OutflowRecord, related: Related, expand: ReadonlySet<Expansion>) {
  if (!expand.has("evidence")) return {};
  const event = related.evidence.get(record.chainEventId);
  if (event === undefined) throw new Error(`chain event ${record.chainEventId} is missing`);
  return {
    evidence: {
      chain_event: {
        id: toPublicId("cev", event.chainEventId as Uuid),
        event_id: event.eventId,
        contract_id: event.contractId,
        type: event.eventType,
        topics_xdr: event.topicsXdr,
        value_xdr: event.valueXdr,
        decoder_version: record.decoderVersion,
      },
      explorer_url: explorerUrl(record.network, record.txHash),
    },
  };
}

/** The chain position every movement shows. */
function chainFields(record: DepositRecord | OutflowRecord) {
  return {
    asset: toAssetRef(record.asset),
    ...money(record.amount, record.asset),
    network: record.network,
    transaction_hash: record.txHash,
    operation_index: record.operationIndex,
    event_index: record.eventIndex,
    ledger: record.ledgerSeq,
    ledger_closed_at: record.ledgerClosedAt.toISOString(),
  };
}

export function toDepositResponse(
  deposit: DepositRecord,
  related: Related,
  expand: ReadonlySet<Expansion>,
): DepositResponse {
  let customer: DepositResponse["customer"] = null;
  if (deposit.customerId !== null && expand.has("customer")) {
    const record = related.customers.get(deposit.customerId);
    if (record === undefined) throw new Error(`customer ${deposit.customerId} is missing`);
    customer = toCustomerResponse(record);
  } else if (deposit.customerId !== null) {
    customer = toPublicId("cus", deposit.customerId as Uuid);
  }
  return {
    id: toPublicId("dep", deposit.id as Uuid),
    object: "deposit",
    environment: deposit.environment,
    status: depositStatus(deposit),
    attribution_status: deposit.attributionStatus,
    unmatched_reason: deposit.unmatchedReason,
    reconciliation_status: deposit.reconciliationStatus,
    customer,
    deposit_address: deposit.depositAddressId === null ? null : toPublicId("addr", deposit.depositAddressId as Uuid),
    destination: toPublicId("dst", deposit.destinationId as Uuid),
    ...chainFields(deposit),
    from: deposit.fromAddress,
    to: deposit.toAddress,
    routing_kind: deposit.routingKind,
    routing_value: deposit.routingValue,
    journal_entry: journalEntryField(deposit, related, expand),
    ...evidenceField(deposit, related, expand),
    created_at: deposit.createdAt.toISOString(),
  };
}

export function toOutflowResponse(
  outflow: OutflowRecord,
  related: Related,
  expand: ReadonlySet<Expansion>,
): OutflowResponse {
  return {
    id: toPublicId("out", outflow.id as Uuid),
    object: "outflow",
    environment: outflow.environment,
    kind: outflow.kind,
    destination: toPublicId("dst", outflow.destinationId as Uuid),
    internal_transfer_to:
      outflow.internalTransferTo === null ? null : toPublicId("dst", outflow.internalTransferTo as Uuid),
    classification_status: outflow.classificationStatus,
    ...chainFields(outflow),
    from: outflow.fromAddress,
    to: outflow.toAddress,
    reconciliation_status: outflow.reconciliationStatus,
    journal_entry: journalEntryField(outflow, related, expand),
    ...evidenceField(outflow, related, expand),
    created_at: outflow.createdAt.toISOString(),
  };
}
