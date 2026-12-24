// Reconciliation runs as the API shows them (P8-T03), read inside `tenantTx` as centrava_app under
// row-level security, and the run object shared with the `reconciliation.completed` event. One
// builder for both, so a webhook and `GET /v1/reconciliation-runs/{id}` can never disagree.
import { toPublicId, type Uuid } from "@centrava/core";
import { and, asc, count, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import type { MovementAsset } from "./movements.js";
import { assets, reconciliationAssetChecks, reconciliationItems, reconciliationRuns } from "./schema/index.js";
import type { Environment, Tx } from "./tenant.js";

export type ReconciliationRunRecord = typeof reconciliationRuns.$inferSelect;
export type ReconciliationRunStatus = ReconciliationRunRecord["status"];

export interface ReconciliationSummary {
  /** Destination and asset pairs compared. */
  items: number;
  /** Pairs whose on-chain balance differs from the ledger. */
  discrepancies: number;
  /** Assets whose ledger accounts do not add up to zero. */
  unbalancedAssets: number;
}

const NOTHING_COMPARED: ReconciliationSummary = { items: 0, discrepancies: 0, unbalancedAssets: 0 };

/** The scope's IDs with their public prefix; null means all. */
function publicScope(ids: unknown, prefix: "dst" | "ast"): string[] | null {
  if (!Array.isArray(ids)) return null;
  return ids.map((id) => toPublicId(prefix, id as Uuid));
}

/** The API's ReconciliationRun, without its results. */
export function reconciliationRunObject(run: ReconciliationRunRecord, summary: ReconciliationSummary) {
  return {
    id: toPublicId("rec", run.id as Uuid),
    object: "reconciliation_run" as const,
    environment: run.environment,
    status: run.status,
    status_reason: run.statusReason,
    scope: {
      destinations: publicScope(run.scope["destinations"], "dst"),
      assets: publicScope(run.scope["assets"], "ast"),
    },
    requested_by: {
      type: run.requestedByType,
      id:
        run.requestedBy === null
          ? null
          : toPublicId(run.requestedByType === "api_key" ? "key" : "usr", run.requestedBy as Uuid),
    },
    snapshot_ledger: run.snapshotLedger,
    summary: {
      items: summary.items,
      matched: summary.items - summary.discrepancies,
      discrepancies: summary.discrepancies,
      unbalanced_assets: summary.unbalancedAssets,
    },
    started_at: run.startedAt.toISOString(),
    finished_at: run.finishedAt?.toISOString() ?? null,
  };
}

/**
 * Takes the tenant's reconciliation lock until the transaction ends, so two concurrent requests
 * cannot both pass the limit on runs in progress.
 */
export async function lockReconciliationRequests(tx: Tx, orgId: string, environment: Environment): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`centrava.reconciliation_runs:${orgId}:${environment}`}, 0))`,
  );
}

/** The tenant's runs that have not finished. */
export async function countRunningReconciliations(tx: Tx): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(reconciliationRuns)
    .where(eq(reconciliationRuns.status, "running"));
  return row?.n ?? 0;
}

export interface ReconciliationRunFilters {
  limit: number;
  startingAfter?: string | undefined;
  statuses?: readonly ReconciliationRunStatus[] | undefined;
  startedGte?: Date | undefined;
  startedLt?: Date | undefined;
}

/** A page of the tenant's runs, newest first (keyset on the UUIDv7 ID). */
export async function listReconciliationRuns(
  tx: Tx,
  filters: ReconciliationRunFilters,
): Promise<{ runs: ReconciliationRunRecord[]; hasMore: boolean }> {
  const rows = await tx
    .select()
    .from(reconciliationRuns)
    .where(
      and(
        filters.startingAfter === undefined ? undefined : lt(reconciliationRuns.id, filters.startingAfter),
        filters.statuses === undefined || filters.statuses.length === 0
          ? undefined
          : inArray(reconciliationRuns.status, [...filters.statuses]),
        filters.startedGte === undefined ? undefined : gte(reconciliationRuns.startedAt, filters.startedGte),
        filters.startedLt === undefined ? undefined : lt(reconciliationRuns.startedAt, filters.startedLt),
      ),
    )
    .orderBy(desc(reconciliationRuns.id))
    .limit(filters.limit + 1);
  return { runs: rows.slice(0, filters.limit), hasMore: rows.length > filters.limit };
}

export async function findReconciliationRun(tx: Tx, id: string): Promise<ReconciliationRunRecord | undefined> {
  const [row] = await tx.select().from(reconciliationRuns).where(eq(reconciliationRuns.id, id)).limit(1);
  return row;
}

/** What each run found, with two queries for the whole page. Every ID asked for is in the map. */
export async function loadReconciliationSummaries(
  tx: Tx,
  runIds: readonly string[],
): Promise<Map<string, ReconciliationSummary>> {
  const summaries = new Map(runIds.map((id) => [id, { ...NOTHING_COMPARED }]));
  if (runIds.length === 0) return summaries;
  const items = await tx
    .select({
      runId: reconciliationItems.runId,
      items: count(),
      discrepancies: sql<number>`(count(*) filter (where ${reconciliationItems.status} = 'discrepancy'))::integer`,
    })
    .from(reconciliationItems)
    .where(inArray(reconciliationItems.runId, [...runIds]))
    .groupBy(reconciliationItems.runId);
  for (const row of items) {
    Object.assign(summaries.get(row.runId) as ReconciliationSummary, {
      items: row.items,
      discrepancies: row.discrepancies,
    });
  }
  const unbalanced = await tx
    .select({ runId: reconciliationAssetChecks.runId, n: count() })
    .from(reconciliationAssetChecks)
    .where(and(inArray(reconciliationAssetChecks.runId, [...runIds]), eq(reconciliationAssetChecks.identityOk, false)))
    .groupBy(reconciliationAssetChecks.runId);
  for (const row of unbalanced) (summaries.get(row.runId) as ReconciliationSummary).unbalancedAssets = row.n;
  return summaries;
}

export type ReconciliationItemRecord = typeof reconciliationItems.$inferSelect & { asset: MovementAsset };
export type ReconciliationAssetCheckRecord = typeof reconciliationAssetChecks.$inferSelect & { asset: MovementAsset };

const ASSET = {
  id: assets.id,
  displaySymbol: assets.displaySymbol,
  contractId: assets.contractId,
  decimals: assets.decimals,
};

/** A run's results: discrepancies first, then by destination and asset. */
export async function loadReconciliationResults(
  tx: Tx,
  runId: string,
): Promise<{ items: ReconciliationItemRecord[]; assetChecks: ReconciliationAssetCheckRecord[] }> {
  const items = await tx
    .select({ item: reconciliationItems, asset: ASSET })
    .from(reconciliationItems)
    .innerJoin(assets, eq(assets.id, reconciliationItems.assetId))
    .where(eq(reconciliationItems.runId, runId))
    .orderBy(
      sql`${reconciliationItems.status} = 'matched'`,
      asc(reconciliationItems.destinationId),
      asc(reconciliationItems.assetId),
    );
  const checks = await tx
    .select({ check: reconciliationAssetChecks, asset: ASSET })
    .from(reconciliationAssetChecks)
    .innerJoin(assets, eq(assets.id, reconciliationAssetChecks.assetId))
    .where(eq(reconciliationAssetChecks.runId, runId))
    .orderBy(asc(reconciliationAssetChecks.identityOk), asc(reconciliationAssetChecks.assetId));
  return {
    items: items.map((row) => ({ ...row.item, asset: row.asset })),
    assetChecks: checks.map((row) => ({ ...row.check, asset: row.asset })),
  };
}
