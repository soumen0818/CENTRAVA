// Deposits and outflows for the API (P5-T10, data-model.md §4.5), read inside `tenantTx` as
// centrava_app: row-level security limits every statement to the principal's organization and
// environment. Only the processor writes these rows (TX2), so everything here is read-only.
//
// Pages are keyset pages on the UUIDv7 primary key, newest first: `id < cursor ORDER BY id DESC`.
// Rows inserted while a client pages through have newer IDs and land before its cursor, so a page
// never repeats or skips a row that existed when the first page was read.
import { and, desc, eq, gte, inArray, lt, type SQL, sql } from "drizzle-orm";
import {
  assets,
  deposits,
  exceptionDeposits,
  exceptions,
  journalEntries,
  ledgerAccounts,
  ledgerPostings,
  outflows,
} from "./schema/index.js";
import type { Environment, Tx } from "./tenant.js";

/** The asset fields a deposit, outflow, posting or balance shows. */
export interface MovementAsset {
  id: string;
  displaySymbol: string;
  contractId: string;
  decimals: number;
}

const ASSET = {
  id: assets.id,
  displaySymbol: assets.displaySymbol,
  contractId: assets.contractId,
  decimals: assets.decimals,
};

/**
 * The API's single deposit status (indexer-and-processing.md §4.2), in priority order:
 * `failed` (not posted) > `unmatched` (posted to suspense) > `credited` (posted to a customer).
 */
export const DEPOSIT_STATUSES = ["credited", "unmatched", "failed"] as const;
export type DepositStatus = (typeof DEPOSIT_STATUSES)[number];

type DepositRow = typeof deposits.$inferSelect;

export function depositStatus(deposit: Pick<DepositRow, "postingStatus" | "attributionStatus">): DepositStatus {
  if (deposit.postingStatus === "failed") return "failed";
  return deposit.attributionStatus === "unmatched" ? "unmatched" : "credited";
}

function depositStatusCondition(status: DepositStatus): SQL | undefined {
  switch (status) {
    case "failed":
      return eq(deposits.postingStatus, "failed");
    case "unmatched":
      return and(eq(deposits.postingStatus, "posted"), eq(deposits.attributionStatus, "unmatched"));
    case "credited":
      return and(
        eq(deposits.postingStatus, "posted"),
        inArray(deposits.attributionStatus, ["attributed", "manually_attributed"]),
      );
  }
}

/** What deposits and outflows share: the token movement and where it is on chain. */
interface MovementRecord {
  id: string;
  environment: Environment;
  network: DepositRow["network"];
  destinationId: string;
  asset: MovementAsset;
  amount: bigint;
  txHash: string;
  operationIndex: number;
  eventIndex: number;
  ledgerSeq: number;
  ledgerClosedAt: Date;
  reconciliationStatus: DepositRow["reconciliationStatus"];
  journalEntryId: string | null;
  chainEventId: string;
  decoderVersion: number;
  createdAt: Date;
}

export interface DepositRecord extends MovementRecord {
  depositAddressId: string | null;
  customerId: string | null;
  fromAddress: string | null;
  toAddress: string;
  routingKind: DepositRow["routingKind"];
  routingValue: string | null;
  attributionStatus: DepositRow["attributionStatus"];
  unmatchedReason: DepositRow["unmatchedReason"];
  postingStatus: DepositRow["postingStatus"];
}

type OutflowRow = typeof outflows.$inferSelect;

export interface OutflowRecord extends MovementRecord {
  kind: OutflowRow["kind"];
  fromAddress: string;
  toAddress: string | null;
  classificationStatus: OutflowRow["classificationStatus"];
  /** The organization's own destination that received the tokens (an internal transfer). */
  internalTransferTo: string | null;
}

/** Filters both lists accept. Ranges are half-open: `gte` included, `lt` excluded. */
export interface MovementFilters {
  limit: number;
  startingAfter?: string | undefined;
  destinationId?: string | undefined;
  assetId?: string | undefined;
  txHash?: string | undefined;
  createdGte?: Date | undefined;
  createdLt?: Date | undefined;
  ledgerGte?: number | undefined;
  ledgerLt?: number | undefined;
}

type MovementTable = typeof deposits | typeof outflows;

function movementConditions(table: MovementTable, filters: MovementFilters): SQL[] {
  const conditions: (SQL | undefined)[] = [
    filters.startingAfter === undefined ? undefined : lt(table.id, filters.startingAfter),
    filters.destinationId === undefined ? undefined : eq(table.destinationId, filters.destinationId),
    filters.assetId === undefined ? undefined : eq(table.assetId, filters.assetId),
    filters.txHash === undefined ? undefined : eq(table.txHash, filters.txHash),
    filters.createdGte === undefined ? undefined : gte(table.createdAt, filters.createdGte),
    filters.createdLt === undefined ? undefined : lt(table.createdAt, filters.createdLt),
    filters.ledgerGte === undefined ? undefined : gte(table.ledgerSeq, filters.ledgerGte),
    filters.ledgerLt === undefined ? undefined : lt(table.ledgerSeq, filters.ledgerLt),
  ];
  return conditions.filter((condition): condition is SQL => condition !== undefined);
}

const movementColumns = (table: MovementTable) => ({
  id: table.id,
  environment: table.environment,
  network: table.network,
  destinationId: table.destinationId,
  asset: ASSET,
  amount: table.amount,
  txHash: table.txHash,
  operationIndex: table.operationIndex,
  eventIndex: table.eventIndex,
  ledgerSeq: table.ledgerSeq,
  ledgerClosedAt: table.ledgerClosedAt,
  reconciliationStatus: table.reconciliationStatus,
  journalEntryId: table.journalEntryId,
  chainEventId: table.chainEventId,
  decoderVersion: table.decoderVersion,
  createdAt: table.createdAt,
});

const DEPOSIT = {
  ...movementColumns(deposits),
  depositAddressId: deposits.depositAddressId,
  customerId: deposits.customerId,
  fromAddress: deposits.fromAddress,
  toAddress: deposits.toAddress,
  routingKind: deposits.routingKind,
  routingValue: deposits.routingValue,
  attributionStatus: deposits.attributionStatus,
  unmatchedReason: deposits.unmatchedReason,
  postingStatus: deposits.postingStatus,
};

const selectDeposits = (tx: Tx) => tx.select(DEPOSIT).from(deposits).innerJoin(assets, eq(assets.id, deposits.assetId));

export interface DepositFilters extends MovementFilters {
  status?: DepositStatus | undefined;
  customerId?: string | undefined;
  depositAddressId?: string | undefined;
  /** Deposits this exception is about: its subject, or those it collected. */
  exceptionId?: string | undefined;
}

/** A page of the tenant's deposits, newest first. */
export async function listDeposits(
  tx: Tx,
  filters: DepositFilters,
): Promise<{ deposits: DepositRecord[]; hasMore: boolean }> {
  const conditions = movementConditions(deposits, filters);
  if (filters.status !== undefined) conditions.push(depositStatusCondition(filters.status) as SQL);
  if (filters.customerId !== undefined) conditions.push(eq(deposits.customerId, filters.customerId));
  if (filters.depositAddressId !== undefined) conditions.push(eq(deposits.depositAddressId, filters.depositAddressId));
  if (filters.exceptionId !== undefined) {
    conditions.push(
      inArray(
        deposits.id,
        tx
          .select({ id: exceptionDeposits.depositId })
          .from(exceptionDeposits)
          .where(eq(exceptionDeposits.exceptionId, filters.exceptionId))
          .unionAll(
            tx
              .select({ id: sql<string>`${exceptions.subjectId}` })
              .from(exceptions)
              .where(and(eq(exceptions.id, filters.exceptionId), eq(exceptions.subjectType, "deposit"))),
          ),
      ),
    );
  }
  const rows = await selectDeposits(tx)
    .where(and(...conditions))
    .orderBy(desc(deposits.id))
    .limit(filters.limit + 1);
  return { deposits: rows.slice(0, filters.limit), hasMore: rows.length > filters.limit };
}

export interface DepositTotal {
  asset: MovementAsset;
  status: DepositStatus;
  /** Start of the hour or day (UTC), when split by one. */
  intervalStart: Date | null;
  count: number;
  amount: bigint;
}

/**
 * Number and exact sum (NUMERIC, never a float) of the tenant's deposits, per asset and status, and
 * per hour or day in UTC when asked for (oldest first).
 */
export async function sumDeposits(
  tx: Tx,
  filters: {
    createdGte: Date;
    createdLt?: Date | undefined;
    destinationId?: string | undefined;
    interval?: "hour" | "day" | undefined;
  },
): Promise<DepositTotal[]> {
  // PostgreSQL expects as many groups as rows and would sort on disk; with this it adds up in memory.
  await tx.execute(sql`set local work_mem = '16MB'`);
  // Added up first, on the few columns it needs; the asset's texts join the handful of results.
  // Grouping 50,000 rows by a text and carrying the asset along sorted them on disk (P10-T02).
  const sums = tx
    .select({
      assetId: deposits.assetId,
      postingStatus: deposits.postingStatus,
      attributionStatus: deposits.attributionStatus,
      bucket: (filters.interval === undefined
        ? sql`null::timestamptz`
        : // An hour or a day in UTC always has the same length, so this equals date_trunc, for less work.
          sql`date_bin(${sql.raw(`'1 ${filters.interval}'`)}, ${deposits.createdAt}, '2000-01-01T00:00:00Z')`
      ).as("bucket"),
      count: sql`count(*)`.as("count"),
      amount: sql`sum(${deposits.amount})`.as("amount"),
    })
    .from(deposits)
    .where(
      and(
        gte(deposits.createdAt, filters.createdGte),
        filters.createdLt === undefined ? undefined : lt(deposits.createdAt, filters.createdLt),
        filters.destinationId === undefined ? undefined : eq(deposits.destinationId, filters.destinationId),
      ),
    )
    .groupBy(deposits.assetId, deposits.postingStatus, deposits.attributionStatus, sql`"bucket"`)
    .as("totals");
  const rows = await tx
    .select({
      asset: ASSET,
      postingStatus: sums.postingStatus,
      attributionStatus: sums.attributionStatus,
      // Milliseconds since 1970: no time zone of the session or driver can shift it.
      bucket: sql<string | null>`(extract(epoch from ${sums.bucket}) * 1000)::bigint::text`,
      count: sql<string>`${sums.count}::text`,
      amount: sql<string>`${sums.amount}::text`,
    })
    .from(sums)
    .innerJoin(assets, eq(assets.id, sums.assetId))
    .orderBy(assets.displaySymbol, assets.id);
  // Several stored states make one API status (attributed by routing or by hand: both credited).
  const totals = new Map<string, DepositTotal>();
  for (const row of rows) {
    const status = depositStatus(row);
    const key = `${row.bucket}:${row.asset.id}:${status}`;
    const total = totals.get(key) ?? {
      asset: row.asset,
      status,
      intervalStart: row.bucket === null ? null : new Date(Number(row.bucket)),
      count: 0,
      amount: 0n,
    };
    total.count += Number(row.count);
    total.amount += BigInt(row.amount);
    totals.set(key, total);
  }
  // Stable: within an interval, assets keep the order of the query.
  return [...totals.values()].sort(
    (a, b) =>
      (a.intervalStart?.getTime() ?? 0) - (b.intervalStart?.getTime() ?? 0) ||
      (a.asset.id === b.asset.id ? DEPOSIT_STATUSES.indexOf(a.status) - DEPOSIT_STATUSES.indexOf(b.status) : 0),
  );
}

export async function findDeposit(tx: Tx, id: string): Promise<DepositRecord | undefined> {
  const [row] = await selectDeposits(tx).where(eq(deposits.id, id)).limit(1);
  return row;
}

/**
 * For an internal transfer, the receiving destination: the vault_holdings account the entry
 * debits (ledger-and-reconciliation.md §3). Null for every other outflow.
 */
const internalTransferTo = sql<string | null>`(
  SELECT ${ledgerAccounts.destinationId}
    FROM ${journalEntries}
    JOIN ${ledgerPostings} ON ${ledgerPostings.journalEntryId} = ${journalEntries.id}
    JOIN ${ledgerAccounts} ON ${ledgerAccounts.id} = ${ledgerPostings.accountId}
   WHERE ${journalEntries.id} = ${outflows.journalEntryId}
     AND ${journalEntries.type} = 'internal_transfer'
     AND ${ledgerAccounts.type} = 'vault_holdings'
     AND ${ledgerPostings.amount} > 0
   LIMIT 1
)`;

const OUTFLOW = {
  ...movementColumns(outflows),
  kind: outflows.kind,
  fromAddress: outflows.fromAddress,
  toAddress: outflows.toAddress,
  classificationStatus: outflows.classificationStatus,
  internalTransferTo,
};

const selectOutflows = (tx: Tx) => tx.select(OUTFLOW).from(outflows).innerJoin(assets, eq(assets.id, outflows.assetId));

export interface OutflowFilters extends MovementFilters {
  kind?: OutflowRow["kind"] | undefined;
  classificationStatus?: OutflowRow["classificationStatus"] | undefined;
}

/** A page of the tenant's outflows, newest first. */
export async function listOutflows(
  tx: Tx,
  filters: OutflowFilters,
): Promise<{ outflows: OutflowRecord[]; hasMore: boolean }> {
  const conditions = movementConditions(outflows, filters);
  if (filters.kind !== undefined) conditions.push(eq(outflows.kind, filters.kind));
  if (filters.classificationStatus !== undefined) {
    conditions.push(eq(outflows.classificationStatus, filters.classificationStatus));
  }
  const rows = await selectOutflows(tx)
    .where(and(...conditions))
    .orderBy(desc(outflows.id))
    .limit(filters.limit + 1);
  return { outflows: rows.slice(0, filters.limit), hasMore: rows.length > filters.limit };
}

export async function findOutflow(tx: Tx, id: string): Promise<OutflowRecord | undefined> {
  const [row] = await selectOutflows(tx).where(eq(outflows.id, id)).limit(1);
  return row;
}

/** The stored chain event behind a deposit or outflow: what the processor decoded. */
export interface MovementEvidence {
  chainEventId: string;
  /** RPC event ID. */
  eventId: string;
  contractId: string;
  eventType: "contract" | "system";
  /** Base64 XDR. */
  topicsXdr: string[];
  valueXdr: string;
}

/**
 * The evidence of the tenant's own deposits and outflows, by chain event ID. Runs through
 * `movement_evidence()` (migration 0021), because centrava_app may not read chain_events; IDs that
 * no movement of the tenant points to are left out.
 */
export async function loadMovementEvidence(tx: Tx, chainEventIds: string[]): Promise<Map<string, MovementEvidence>> {
  if (chainEventIds.length === 0) return new Map();
  const result = await tx.execute<{
    chain_event_id: string;
    event_id: string;
    contract_id: string;
    event_type: MovementEvidence["eventType"];
    topics_xdr: string[];
    value_xdr: string;
  }>(sql`SELECT * FROM public.movement_evidence(${`{${[...new Set(chainEventIds)].join(",")}}`}::uuid[])`);
  return new Map(
    result.rows.map((row) => [
      row.chain_event_id,
      {
        chainEventId: row.chain_event_id,
        eventId: row.event_id,
        contractId: row.contract_id,
        eventType: row.event_type,
        topicsXdr: row.topics_xdr,
        valueXdr: row.value_xdr,
      },
    ]),
  );
}
