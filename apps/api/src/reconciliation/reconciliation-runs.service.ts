// Reconciliation runs (P8-T03): the API stores the request, and the worker executes it and stores
// the results (apps/worker/src/reconciliation). Nothing here can write a result: the database gives
// this role only the columns of a request.
import { parsePublicId, toPublicId, type Uuid } from "@centrava/core";
import {
  type AppDatabase,
  countRunningReconciliations,
  findAsset,
  findDestination,
  findReconciliationRun,
  insertReconciliationRun,
  listReconciliationRuns,
  loadReconciliationResults,
  loadReconciliationSummaries,
  lockReconciliationRequests,
  type ReconciliationAssetCheckRecord,
  type ReconciliationItemRecord,
  type ReconciliationRunRecord,
  type ReconciliationSummary,
  reconciliationRunObject,
  type Tx,
} from "@centrava/db";
import {
  type createReconciliationRun,
  DEFAULT_PAGE_SIZE,
  type getReconciliationRun,
  type listReconciliationRuns as listRoute,
  MAX_RUNNING_RECONCILIATIONS,
  type RouteInput,
  type RouteOutput,
} from "@centrava/schemas";
import { Inject, Injectable } from "@nestjs/common";
import { AuditService, type RequestOrigin } from "../audit/audit.service.js";
import type { Principal } from "../auth/principal.js";
import { APP_DATABASE } from "../database/database.module.js";
import { ApiError } from "../http/api-error.js";
import { money, toAssetRef } from "../ledger/ledger-responses.js";

type RunWithResults = RouteOutput<typeof getReconciliationRun>;

const publicException = (id: string | null) => (id === null ? null : toPublicId("exc", id as Uuid));

function toItem(item: ReconciliationItemRecord): RunWithResults["items"][number] {
  return {
    destination: toPublicId("dst", item.destinationId as Uuid),
    asset: toAssetRef(item.asset),
    ledger: item.snapshotLedger,
    onchain_balance: money(item.onchainBalance, item.asset),
    ledger_balance: money(item.ledgerVaultBalance, item.asset),
    difference: money(item.diff, item.asset),
    // Credit-normal, as in GET /v1/balances: money held for someone shows as a positive number.
    suspense: money(-item.suspenseTotal, item.asset),
    unclassified_outflow: money(item.unclassifiedOutflowTotal, item.asset),
    status: item.status,
    flags: item.sanityFlags,
    exception: publicException(item.exceptionId),
  };
}

function toAssetCheck(check: ReconciliationAssetCheckRecord): RunWithResults["asset_checks"][number] {
  return {
    asset: toAssetRef(check.asset),
    ledger: check.snapshotLedger,
    holdings: money(check.vaultHoldingsTotal, check.asset),
    customer_liability: money(-check.customerLiabilityTotal, check.asset),
    suspense: money(-check.suspenseTotal, check.asset),
    unclassified_outflow: money(check.unclassifiedOutflowTotal, check.asset),
    treasury_out: money(check.treasuryOutTotal, check.asset),
    adjustments: money(check.adjustmentsTotal, check.asset),
    imbalance: money(check.identityImbalance, check.asset),
    balanced: check.identityOk,
    flags: check.sanityFlags,
    exception: publicException(check.exceptionId),
  };
}

async function present(tx: Tx, runs: readonly ReconciliationRunRecord[]) {
  const summaries = await loadReconciliationSummaries(
    tx,
    runs.map((run) => run.id),
  );
  return runs.map((run) => reconciliationRunObject(run, summaries.get(run.id) as ReconciliationSummary));
}

@Injectable()
export class ReconciliationRunsService {
  constructor(
    @Inject(APP_DATABASE) private readonly database: AppDatabase,
    private readonly audit: AuditService,
  ) {}

  async create(
    principal: Principal,
    body: RouteInput<typeof createReconciliationRun>["body"],
    origin: RequestOrigin,
  ): Promise<RouteOutput<typeof createReconciliationRun>> {
    const destinations = body.destinations && [...new Set(body.destinations)].map((id) => parsePublicId("dst", id));
    const assets = body.assets && [...new Set(body.assets)].map((id) => parsePublicId("ast", id));
    const { actor, orgId, environment } = principal;

    return this.database.tenantTx(principal, async (tx) => {
      for (const id of destinations ?? []) {
        if ((await findDestination(tx, id)) === undefined) {
          throw new ApiError("resource_not_found", `No destination with the ID ${toPublicId("dst", id)}.`);
        }
      }
      for (const id of assets ?? []) {
        if ((await findAsset(tx, id)) === undefined) {
          throw new ApiError("resource_not_found", `No asset with the ID ${toPublicId("ast", id)}.`);
        }
      }
      await lockReconciliationRequests(tx, orgId, environment);
      if ((await countRunningReconciliations(tx)) >= MAX_RUNNING_RECONCILIATIONS) {
        throw new ApiError(
          "reconciliation_limit_reached",
          `${MAX_RUNNING_RECONCILIATIONS} reconciliation runs are already in progress. Wait for one to finish.`,
        );
      }
      const id = await insertReconciliationRun(
        tx,
        { orgId, environment },
        {
          scope: {
            ...(destinations === undefined ? {} : { destinations }),
            ...(assets === undefined ? {} : { assets }),
          },
          requestedBy: { type: actor.type, id: actor.type === "user" ? actor.userId : actor.apiKeyId },
        },
      );
      const run = await findReconciliationRun(tx, id);
      if (run === undefined) throw new Error(`reconciliation run ${id} disappeared after its insert`);
      const [response] = await present(tx, [run]);
      if (response === undefined) throw new Error(`reconciliation run ${id} could not be presented`);
      await this.audit.record(tx, principal, origin, {
        action: "reconciliation.run_started",
        target: { type: "reconciliation_run", id },
        metadata: { ...response.scope },
      });
      return response;
    });
  }

  async list(
    principal: Principal,
    query: RouteInput<typeof listRoute>["query"],
  ): Promise<RouteOutput<typeof listRoute>> {
    const { data, hasMore } = await this.database.tenantTx(principal, async (tx) => {
      const page = await listReconciliationRuns(tx, {
        limit: query.limit ?? DEFAULT_PAGE_SIZE,
        startingAfter: query.starting_after === undefined ? undefined : parsePublicId("rec", query.starting_after),
        statuses: query.status,
        startedGte: query["started[gte]"],
        startedLt: query["started[lt]"],
      });
      return { data: await present(tx, page.runs), hasMore: page.hasMore };
    });
    return { object: "list", data, has_more: hasMore, next_cursor: hasMore ? (data.at(-1)?.id ?? null) : null };
  }

  async get(principal: Principal, id: string): Promise<RunWithResults> {
    const found = await this.database.tenantTx(principal, async (tx) => {
      const run = await findReconciliationRun(tx, id);
      if (run === undefined) return undefined;
      const { items, assetChecks } = await loadReconciliationResults(tx, id);
      const summary = {
        items: items.length,
        discrepancies: items.filter((item) => item.status === "discrepancy").length,
        unbalancedAssets: assetChecks.filter((check) => !check.identityOk).length,
      };
      return {
        ...reconciliationRunObject(run, summary),
        items: items.map(toItem),
        asset_checks: assetChecks.map(toAssetCheck),
      };
    });
    if (found === undefined) throw new ApiError("resource_not_found", "No reconciliation run with this ID.");
    return found;
  }
}
