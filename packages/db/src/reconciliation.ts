// Reconciliation runs (P8-T02, ledger-and-reconciliation.md §6): the database side of the worker's
// job. The worker claims a run, reads the balances from the network, and calls
// `completeReconciliationRun` until the indexer has caught up with the ledgers they were read at.
//
// Completing is one REPEATABLE READ transaction, so "the indexer has processed everything up to L"
// and "the ledger's sums up to L" are read from the same snapshot. Results, exceptions, the marks on
// deposits and outflows, the run's status and its event commit together or not at all.
//
// A run is claimed with a lease. `attempts` is the fence: each claim raises it, and only the latest
// claim may change the run, so a worker that lost its lease without noticing changes nothing.
//
// centrava_system bypasses row-level security: every query here names the tenant itself.
import { DomainError, newUuid, rawAmount, toPublicId, type Uuid } from "@centrava/core";
import { type AccountTotals, reconcile, ZERO_TOTALS } from "@centrava/ledger";
import { and, asc, eq, inArray, isNull, lt, lte, ne, or, type SQL, sql } from "drizzle-orm";
import { insertEvent, OUTBOX_API_VERSION } from "./events.js";
import { announceException, type ExceptionToOpen, openException } from "./exceptions.js";
import { environmentOf } from "./indexer/halt.js";
import { currentNetworkEpoch, type NetworkId } from "./indexer/streams.js";
import {
  assets,
  chainEvents,
  deposits,
  destinationAssets,
  destinations,
  indexerStreams,
  journalEntries,
  ledgerAccounts,
  ledgerPostings,
  outflows,
  type ReconciliationStatusReason,
  reconciliationAssetChecks,
  reconciliationItems,
  reconciliationRuns,
  streamWatches,
} from "./schema/index.js";
import type { SystemDatabase, TenantPrincipal, Tx } from "./tenant.js";

export type { ReconciliationStatusReason } from "./schema/index.js";

type RunRow = typeof reconciliationRuns.$inferSelect;

/** What a run covers. A missing list means all. IDs are database UUIDs. */
export interface ReconciliationScope {
  readonly destinations?: readonly string[];
  readonly assets?: readonly string[];
}

/** A run this worker holds. `attempt` proves it: a later claim has a higher one. */
export interface ClaimedRun {
  readonly id: Uuid;
  readonly tenant: TenantPrincipal;
  /** As stored; read by `loadReconciliationTargets`. */
  readonly scope: Record<string, unknown>;
  /** 1 for the first claim. */
  readonly attempt: number;
}

/** One balance to read: a destination and a token on its allow-list. */
export interface ReconciliationTarget {
  readonly destinationId: Uuid;
  readonly address: string;
  readonly assetId: Uuid;
  /** A verified SAC (the allow-list accepts nothing else). */
  readonly contractId: string;
}

/** What the network answered for a target. */
export interface ReconciliationReading extends ReconciliationTarget {
  readonly balance: bigint;
  /** The balance is true for exactly this ledger. */
  readonly ledger: number;
}

export type ReconciliationCompletion =
  | {
      readonly status: "completed";
      readonly result: "matched" | "discrepancy";
      readonly items: number;
      readonly discrepancies: number;
      readonly snapshotLedger: number;
    }
  /** The indexer has not processed everything up to the readings yet: try again. */
  | { readonly status: "waiting" }
  /** The indexer is halted before the readings and will not get there by itself. */
  | { readonly status: "halted" }
  /** Another worker claimed the run meanwhile: stop. */
  | { readonly status: "lost" };

/** R3: suspense and unexplained outflows older than this raise a flag (never a discrepancy). */
const MAX_OPEN_AGE_MS = 7 * 24 * 60 * 60 * 1_000;

/** Adds a run for the worker to execute. */
export async function insertReconciliationRun(
  tx: Tx,
  tenant: TenantPrincipal,
  request: {
    readonly scope?: ReconciliationScope;
    readonly requestedBy: { readonly type: "system" } | { readonly type: "user" | "api_key"; readonly id: string };
  },
): Promise<Uuid> {
  const id = newUuid();
  await tx.insert(reconciliationRuns).values({
    id,
    orgId: tenant.orgId,
    environment: tenant.environment,
    requestedByType: request.requestedBy.type,
    requestedBy: request.requestedBy.type === "system" ? null : request.requestedBy.id,
    scope: { ...request.scope },
  });
  return id;
}

function parseScope(scope: Record<string, unknown>): ReconciliationScope {
  const ids = (key: "destinations" | "assets"): readonly string[] | undefined => {
    const value = scope[key];
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || !value.every((id) => typeof id === "string")) {
      throw new DomainError("invariant_violation", `reconciliation scope: ${key} is not a list of IDs`);
    }
    return value as string[];
  };
  const [scopeDestinations, scopeAssets] = [ids("destinations"), ids("assets")];
  return {
    ...(scopeDestinations === undefined ? {} : { destinations: scopeDestinations }),
    ...(scopeAssets === undefined ? {} : { assets: scopeAssets }),
  };
}

const leaseUntil = (ms: number) => sql`now() + ${ms} * interval '1 millisecond'`;

/**
 * Claims the oldest waiting run of the network's environment, or one whose worker stopped renewing
 * its lease. Null when there is nothing to do.
 */
export async function claimReconciliationRun(
  database: SystemDatabase,
  network: NetworkId,
  leaseMs: number,
): Promise<ClaimedRun | null> {
  const row = await database.systemTx(async (tx) => {
    const [waiting] = await tx
      .select({ id: reconciliationRuns.id })
      .from(reconciliationRuns)
      .where(
        and(
          eq(reconciliationRuns.environment, environmentOf(network)),
          eq(reconciliationRuns.status, "running"),
          or(isNull(reconciliationRuns.leaseExpiresAt), lt(reconciliationRuns.leaseExpiresAt, sql`now()`)),
        ),
      )
      .orderBy(asc(reconciliationRuns.id))
      .limit(1)
      .for("update", { skipLocked: true });
    if (waiting === undefined) return undefined;
    const [claimed] = await tx
      .update(reconciliationRuns)
      .set({ attempts: sql`${reconciliationRuns.attempts} + 1`, leaseExpiresAt: leaseUntil(leaseMs) })
      .where(eq(reconciliationRuns.id, waiting.id))
      .returning();
    return claimed;
  });
  if (row === undefined) return null;
  return {
    id: row.id as Uuid,
    tenant: { orgId: row.orgId, environment: row.environment },
    scope: row.scope,
    attempt: row.attempts,
  };
}

/** The run, only while this claim is the latest one and the run is not finished. */
const stillMine = (run: ClaimedRun): SQL =>
  and(
    eq(reconciliationRuns.id, run.id),
    eq(reconciliationRuns.status, "running"),
    eq(reconciliationRuns.attempts, run.attempt),
  ) as SQL;

/** Extends the lease. False: another worker has the run now. */
export async function renewReconciliationRun(
  database: SystemDatabase,
  run: ClaimedRun,
  leaseMs: number,
): Promise<boolean> {
  const renewed = await database.systemTx((tx) =>
    tx
      .update(reconciliationRuns)
      .set({ leaseExpiresAt: leaseUntil(leaseMs) })
      .where(stillMine(run))
      .returning({ id: reconciliationRuns.id }),
  );
  return renewed.length === 1;
}

/** Gives the run back: any worker may claim it after `delayMs`. */
export async function releaseReconciliationRun(database: SystemDatabase, run: ClaimedRun, delayMs = 0): Promise<void> {
  await renewReconciliationRun(database, run, delayMs);
}

/**
 * What the run must check, on the network's current epoch: each asset a destination accepts. One it
 * no longer accepts still counts while the ledger has an account for it, because the tokens may
 * still be there; an asset named in the scope always counts.
 */
export async function loadReconciliationTargets(
  database: SystemDatabase,
  run: ClaimedRun,
  network: NetworkId,
): Promise<ReconciliationTarget[]> {
  const { tenant } = run;
  const scope = parseScope(run.scope);
  const hasAccount = sql`EXISTS (
    SELECT 1 FROM ${ledgerAccounts} acc
     WHERE acc.org_id = ${destinationAssets.orgId} AND acc.environment = ${destinationAssets.environment}
       AND acc.destination_id = ${destinationAssets.destinationId} AND acc.asset_id = ${destinationAssets.assetId})`;
  const rows = await database.systemTx(async (tx) =>
    tx
      .select({
        destinationId: destinations.id,
        address: destinations.address,
        assetId: assets.id,
        contractId: assets.contractId,
      })
      .from(destinationAssets)
      .innerJoin(destinations, eq(destinations.id, destinationAssets.destinationId))
      .innerJoin(assets, eq(assets.id, destinationAssets.assetId))
      .where(
        and(
          eq(destinationAssets.orgId, tenant.orgId),
          eq(destinationAssets.environment, tenant.environment),
          eq(destinations.network, network),
          eq(destinations.networkEpoch, await currentNetworkEpoch(tx, network)),
          scope.destinations === undefined ? undefined : inArray(destinations.id, [...scope.destinations]),
          scope.assets === undefined
            ? or(eq(destinationAssets.enabled, true), hasAccount)
            : inArray(assets.id, [...scope.assets]),
        ),
      )
      .orderBy(asc(destinations.id), asc(assets.id)),
  );
  return rows as ReconciliationTarget[];
}

/** Has the indexer stored and processed everything up to the ledger of each reading? */
async function indexerReached(
  tx: Tx,
  network: NetworkId,
  readings: readonly ReconciliationReading[],
): Promise<"reached" | "waiting" | "halted"> {
  const needed = new Map<string, number>();
  for (const { destinationId, ledger } of readings) {
    needed.set(destinationId, Math.max(ledger, needed.get(destinationId) ?? 0));
  }
  const watches = await tx
    .select({
      destinationId: streamWatches.destinationId,
      watch: streamWatches.status,
      stream: indexerStreams.status,
      cursorLedger: indexerStreams.cursorLedger,
    })
    .from(streamWatches)
    .innerJoin(indexerStreams, eq(indexerStreams.id, streamWatches.streamId))
    .where(inArray(streamWatches.destinationId, [...needed.keys()]));
  // `catching_up`: the stream has not gone back to the destination's first ledger yet.
  const behind = watches.filter(
    (w) => w.watch !== "watching" || (w.cursorLedger ?? 0) < (needed.get(w.destinationId) as number),
  );
  if (behind.some((w) => w.stream !== "running")) return "halted";
  if (behind.length > 0 || watches.length < needed.size) return "waiting";

  const [pending] = await tx
    .select({ id: chainEvents.id })
    .from(chainEvents)
    .where(
      and(
        eq(chainEvents.network, network),
        eq(chainEvents.networkEpoch, await currentNetworkEpoch(tx, network)),
        eq(chainEvents.processingStatus, "pending"),
        lte(chainEvents.ledger, Math.max(...needed.values())),
      ),
    )
    .limit(1);
  return pending === undefined ? "reached" : "waiting";
}

interface DestinationSums {
  vault_holdings: bigint;
  suspense: bigint;
  unclassified_outflow: bigint;
}

const pairKey = (destinationId: string, assetId: string) => `${destinationId}:${assetId}`;

/** Each destination's account balances, each up to the ledger its own reading was taken at. */
async function destinationSums(
  tx: Tx,
  tenant: TenantPrincipal,
  readings: readonly ReconciliationReading[],
): Promise<Map<string, DestinationSums>> {
  const wanted = sql.join(
    readings.map((r) => sql`(${r.destinationId}::uuid, ${r.assetId}::uuid, ${r.ledger}::integer)`),
    sql`, `,
  );
  const { rows } = await tx.execute<{
    destination_id: string;
    asset_id: string;
    type: keyof DestinationSums;
    total: string;
  }>(sql`
    SELECT acc.destination_id, acc.asset_id, acc.type, sum(p.amount)::text AS total
      FROM (VALUES ${wanted}) AS wanted (destination_id, asset_id, ledger)
      JOIN ${ledgerAccounts} acc
        ON acc.org_id = ${tenant.orgId} AND acc.environment = ${tenant.environment}
       AND acc.destination_id = wanted.destination_id AND acc.asset_id = wanted.asset_id
       AND acc.type IN ('vault_holdings', 'suspense', 'unclassified_outflow')
      JOIN ${ledgerPostings} p ON p.account_id = acc.id AND p.ledger_seq <= wanted.ledger
     GROUP BY acc.destination_id, acc.asset_id, acc.type`);
  const sums = new Map<string, DestinationSums>();
  for (const { destinationId, assetId } of readings) {
    sums.set(pairKey(destinationId, assetId), { vault_holdings: 0n, suspense: 0n, unclassified_outflow: 0n });
  }
  for (const row of rows) {
    const pair = sums.get(pairKey(row.destination_id, row.asset_id)) as DestinationSums;
    pair[row.type] = BigInt(row.total);
  }
  return sums;
}

interface AssetFacts {
  totals: AccountTotals;
  customersWithDebitBalance: number;
  oldestSuspenseAt: Date | null;
  oldestUnclassifiedOutflowAt: Date | null;
}

/** R2 and R3: every account of the tenant in the asset, up to the snapshot ledger. */
async function assetFacts(
  tx: Tx,
  tenant: TenantPrincipal,
  assetId: string,
  snapshotLedger: number,
): Promise<AssetFacts> {
  const totals: Record<keyof AccountTotals, bigint> = { ...ZERO_TOTALS };
  const { rows } = await tx.execute<{ type: keyof AccountTotals; total: string; debit_accounts: number }>(sql`
    SELECT type, sum(balance)::text AS total, count(*) FILTER (WHERE balance > 0)::integer AS debit_accounts
      FROM (
        SELECT acc.type, sum(p.amount) AS balance
          FROM ${ledgerAccounts} acc
          JOIN ${ledgerPostings} p ON p.account_id = acc.id AND p.ledger_seq <= ${snapshotLedger}
         WHERE acc.org_id = ${tenant.orgId} AND acc.environment = ${tenant.environment}
           AND acc.asset_id = ${assetId}
         GROUP BY acc.id
      ) balances
     GROUP BY type`);
  let customersWithDebitBalance = 0;
  for (const row of rows) {
    totals[row.type] = BigInt(row.total);
    if (row.type === "customer_liability") customersWithDebitBalance = row.debit_accounts;
  }

  const [suspense] = await tx
    .select({ at: sql<Date | null>`min(${deposits.ledgerClosedAt})`.mapWith(deposits.ledgerClosedAt) })
    .from(deposits)
    .where(
      and(
        eq(deposits.orgId, tenant.orgId),
        eq(deposits.environment, tenant.environment),
        eq(deposits.assetId, assetId),
        eq(deposits.attributionStatus, "unmatched"),
        lte(deposits.ledgerSeq, snapshotLedger),
      ),
    );
  const [outflow] = await tx
    .select({ at: sql<Date | null>`min(${outflows.ledgerClosedAt})`.mapWith(outflows.ledgerClosedAt) })
    .from(outflows)
    // A transfer between the tenant's own destinations explains itself.
    .innerJoin(
      journalEntries,
      and(eq(journalEntries.id, outflows.journalEntryId), eq(journalEntries.type, "outflow_detected")),
    )
    .where(
      and(
        eq(outflows.orgId, tenant.orgId),
        eq(outflows.environment, tenant.environment),
        eq(outflows.assetId, assetId),
        eq(outflows.classificationStatus, "unclassified"),
        lte(outflows.ledgerSeq, snapshotLedger),
      ),
    );
  return {
    totals,
    customersWithDebitBalance,
    oldestSuspenseAt: suspense?.at ?? null,
    oldestUnclassifiedOutflowAt: outflow?.at ?? null,
  };
}

/** Opens (or updates) the exception and announces a new one. Returns its ID. */
async function report(tx: Tx, exception: ExceptionToOpen): Promise<string> {
  const opened = await openException(tx, exception);
  await announceException(tx, opened, exception);
  return opened.id;
}

/**
 * Marks the deposits and outflows a result covers. A match covers everything up to its ledger. A
 * discrepancy marks only what no earlier match covered: those are the records to look at first.
 */
async function markMovements(
  tx: Tx,
  tenant: TenantPrincipal,
  reading: ReconciliationReading,
  matched: boolean,
): Promise<void> {
  for (const table of [deposits, outflows]) {
    await tx
      .update(table)
      .set({ reconciliationStatus: matched ? "reconciled" : "discrepancy" })
      .where(
        and(
          eq(table.orgId, tenant.orgId),
          eq(table.environment, tenant.environment),
          eq(table.destinationId, reading.destinationId),
          eq(table.assetId, reading.assetId),
          lte(table.ledgerSeq, reading.ledger),
          matched ? ne(table.reconciliationStatus, "reconciled") : eq(table.reconciliationStatus, "unreconciled"),
        ),
      );
  }
}

/** Ends the run and tells the tenant (`reconciliation.completed`), in the caller's transaction. */
async function finishRun(
  tx: Tx,
  run: ClaimedRun,
  outcome: {
    status: Exclude<RunRow["status"], "running">;
    statusReason: ReconciliationStatusReason | null;
    snapshotLedger: number | null;
    items: number;
    discrepancies: number;
  },
): Promise<boolean> {
  const [row] = await tx
    .update(reconciliationRuns)
    .set({
      status: outcome.status,
      statusReason: outcome.statusReason,
      snapshotLedger: outcome.snapshotLedger,
      finishedAt: sql`now()`,
      leaseExpiresAt: null,
    })
    .where(stillMine(run))
    .returning({ startedAt: reconciliationRuns.startedAt, finishedAt: reconciliationRuns.finishedAt });
  if (row === undefined) return false;
  await insertEvent(tx, {
    id: newUuid(),
    ...run.tenant,
    type: "reconciliation.completed",
    eventKey: `reconciliation.completed:${run.id}`,
    apiVersion: OUTBOX_API_VERSION,
    // Without the items: a run can cover many destinations, and a payload is at most 64 KB.
    object: {
      id: toPublicId("rec", run.id),
      object: "reconciliation_run",
      environment: run.tenant.environment,
      status: outcome.status,
      status_reason: outcome.statusReason,
      snapshot_ledger: outcome.snapshotLedger,
      summary: {
        items: outcome.items,
        matched: outcome.items - outcome.discrepancies,
        discrepancies: outcome.discrepancies,
      },
      started_at: row.startedAt.toISOString(),
      finished_at: (row.finishedAt as Date).toISOString(),
    },
  });
  return true;
}

/** Ends a run that has no result. False: another worker has it now. */
export async function endReconciliationRun(
  database: SystemDatabase,
  run: ClaimedRun,
  status: "incomplete" | "failed",
  statusReason: ReconciliationStatusReason,
): Promise<boolean> {
  return database.systemTx((tx) =>
    finishRun(tx, run, { status, statusReason, snapshotLedger: null, items: 0, discrepancies: 0 }),
  );
}

/**
 * Compares the readings with the ledger and finishes the run, if the indexer has processed every
 * ledger the readings were taken at; otherwise changes nothing and says so.
 *
 * May throw a serialization failure (`isTransient`) when it meets a concurrent change: call again.
 */
export async function completeReconciliationRun(
  database: SystemDatabase,
  run: ClaimedRun,
  network: NetworkId,
  readings: readonly ReconciliationReading[],
  options: { readonly now?: Date } = {},
): Promise<ReconciliationCompletion> {
  if (readings.length === 0) throw new DomainError("invariant_violation", "a reconciliation needs readings");
  const { tenant } = run;
  return database.systemTx(
    async (tx) => {
      const [mine] = await tx
        .select({ id: reconciliationRuns.id })
        .from(reconciliationRuns)
        .where(stillMine(run))
        .for("update");
      if (mine === undefined) return { status: "lost" } as const;
      const indexer = await indexerReached(tx, network, readings);
      if (indexer !== "reached") return { status: indexer } as const;

      const snapshotLedger = Math.max(...readings.map((r) => r.ledger));
      const sums = await destinationSums(tx, tenant, readings);
      const runId = toPublicId("rec", run.id);
      let discrepancies = 0;
      let identityOk = true;

      for (const assetId of [...new Set(readings.map((r) => r.assetId))]) {
        const [asset] = await tx
          .select({ symbol: assets.displaySymbol, contractId: assets.contractId })
          .from(assets)
          .where(eq(assets.id, assetId));
        if (asset === undefined) throw new DomainError("invariant_violation", "reconciled asset does not exist");
        const ofAsset = readings.filter((r) => r.assetId === assetId);
        const facts = await assetFacts(tx, tenant, assetId, snapshotLedger);
        const result = reconcile({
          assetId,
          snapshotLedger,
          destinations: ofAsset.map((r) => {
            const sum = sums.get(pairKey(r.destinationId, assetId)) as DestinationSums;
            return {
              destinationId: r.destinationId,
              onchainBalance: r.balance,
              vaultBalance: sum.vault_holdings,
              suspenseBalance: sum.suspense,
              unclassifiedOutflowBalance: sum.unclassified_outflow,
            };
          }),
          totals: facts.totals,
          sanity: {
            now: options.now ?? new Date(),
            customersWithDebitBalance: facts.customersWithDebitBalance,
            oldestSuspenseAt: facts.oldestSuspenseAt,
            oldestUnclassifiedOutflowAt: facts.oldestUnclassifiedOutflowAt,
            maxSuspenseAgeMs: MAX_OPEN_AGE_MS,
            maxUnclassifiedOutflowAgeMs: MAX_OPEN_AGE_MS,
          },
        });

        // R2: the ledger itself does not add up. No result of this asset can be trusted.
        let identityException: string | null = null;
        if (!result.identityOk) {
          identityOk = false;
          identityException = await report(tx, {
            ...tenant,
            type: "reconciliation_discrepancy",
            severity: "critical",
            title: `The ledger's ${asset.symbol} accounts do not add up to zero`,
            details: {
              check: "accounting_identity",
              run: runId,
              asset: asset.contractId,
              symbol: asset.symbol,
              imbalance: result.identityImbalance.toString(),
              ledger: snapshotLedger,
            },
            dedupeKey: `reconciliation_identity:${assetId}`,
          });
        }
        await tx.insert(reconciliationAssetChecks).values({
          id: newUuid(),
          ...tenant,
          runId: run.id,
          assetId,
          snapshotLedger,
          vaultHoldingsTotal: rawAmount(facts.totals.vault_holdings),
          customerLiabilityTotal: rawAmount(facts.totals.customer_liability),
          suspenseTotal: rawAmount(facts.totals.suspense),
          unclassifiedOutflowTotal: rawAmount(facts.totals.unclassified_outflow),
          treasuryOutTotal: rawAmount(facts.totals.treasury_out),
          adjustmentsTotal: rawAmount(facts.totals.adjustments),
          sanityFlags: [...result.flags],
          exceptionId: identityException,
        });

        // R1: one item per destination, in the order of the readings.
        for (const [i, item] of result.destinations.entries()) {
          const reading = ofAsset[i] as ReconciliationReading;
          const matched = item.status === "matched";
          let exceptionId: string | null = null;
          if (!matched) {
            discrepancies++;
            const [destination] = await tx
              .select({ label: destinations.label, watchFromLedger: destinations.watchFromLedger })
              .from(destinations)
              .where(eq(destinations.id, reading.destinationId));
            exceptionId = await report(tx, {
              ...tenant,
              type: "reconciliation_discrepancy",
              severity: "critical",
              // No amounts: a repeat updates the details, not the title.
              title: `${destination?.label ?? "A destination"} holds a different amount of ${asset.symbol} than the ledger records`,
              details: {
                check: "chain_balance",
                run: runId,
                destination: toPublicId("dst", reading.destinationId),
                asset: asset.contractId,
                symbol: asset.symbol,
                onchainBalance: item.onchainBalance.toString(),
                ledgerBalance: item.vaultBalance.toString(),
                difference: item.diff.toString(),
                ledger: reading.ledger,
                // What the address held before this ledger is not in Centrava's ledger.
                recordedFromLedger: destination?.watchFromLedger ?? null,
              },
              dedupeKey: `reconciliation_discrepancy:${reading.destinationId}:${assetId}`,
              subject: { type: "destination", id: reading.destinationId },
            });
          }
          await tx.insert(reconciliationItems).values({
            id: newUuid(),
            ...tenant,
            runId: run.id,
            destinationId: reading.destinationId,
            assetId,
            snapshotLedger: reading.ledger,
            onchainBalance: rawAmount(item.onchainBalance),
            ledgerVaultBalance: rawAmount(item.vaultBalance),
            suspenseTotal: rawAmount((sums.get(pairKey(reading.destinationId, assetId)) as DestinationSums).suspense),
            unclassifiedOutflowTotal: rawAmount(
              (sums.get(pairKey(reading.destinationId, assetId)) as DestinationSums).unclassified_outflow,
            ),
            sanityFlags: [...item.flags],
            exceptionId,
          });
          if (!matched || result.identityOk) await markMovements(tx, tenant, reading, matched);
        }
      }

      const result = discrepancies === 0 && identityOk ? "matched" : "discrepancy";
      await finishRun(tx, run, {
        status: result,
        statusReason: null,
        snapshotLedger,
        items: readings.length,
        discrepancies,
      });
      return { status: "completed", result, items: readings.length, discrepancies, snapshotLedger } as const;
    },
    { isolationLevel: "repeatable read" },
  );
}
