// Deposits and outflows, read-only (P5-T10). The processor creates them from chain events; the API
// only shows them, with filters, stable cursor pages and `expand[]`.
import { parsePublicId } from "@centrava/core";
import { type AppDatabase, findDeposit, findOutflow, listDeposits, listOutflows, sumDeposits } from "@centrava/db";
import {
  DEFAULT_PAGE_SIZE,
  DEPOSIT_TOTAL_MAX_DAYS,
  type getDeposit,
  type getOutflow,
  type listDeposits as listDepositsRoute,
  type listDepositTotals,
  type listOutflows as listOutflowsRoute,
  type RouteInput,
  type RouteOutput,
} from "@centrava/schemas";
import { Inject, Injectable } from "@nestjs/common";
import type { Principal } from "../auth/principal.js";
import { APP_DATABASE } from "../database/database.module.js";
import { ApiError } from "../http/api-error.js";
import { money, toAssetRef } from "../ledger/ledger-responses.js";
import {
  type DepositResponse,
  expansions,
  loadRelated,
  type OutflowResponse,
  toDepositResponse,
  toOutflowResponse,
} from "./movement-responses.js";

type DepositQuery = RouteInput<typeof listDepositsRoute>["query"];
type OutflowQuery = RouteInput<typeof listOutflowsRoute>["query"];

const optionalId = <P extends "dep" | "out" | "cus" | "addr" | "dst" | "ast" | "exc">(
  prefix: P,
  id: string | undefined,
) => (id === undefined ? undefined : parsePublicId(prefix, id));

/** The filters deposits and outflows share. */
function commonFilters(query: DepositQuery | OutflowQuery) {
  return {
    limit: query.limit ?? DEFAULT_PAGE_SIZE,
    destinationId: optionalId("dst", query.destination),
    assetId: optionalId("ast", query.asset),
    txHash: query.transaction_hash,
    createdGte: query["created[gte]"],
    createdLt: query["created[lt]"],
    ledgerGte: query["ledger[gte]"],
    ledgerLt: query["ledger[lt]"],
  };
}

function page<T extends { id: string }>(data: T[], hasMore: boolean) {
  return { object: "list" as const, data, has_more: hasMore, next_cursor: hasMore ? (data.at(-1)?.id ?? null) : null };
}

@Injectable()
export class MovementsService {
  constructor(@Inject(APP_DATABASE) private readonly database: AppDatabase) {}

  async listDeposits(principal: Principal, query: DepositQuery): Promise<RouteOutput<typeof listDepositsRoute>> {
    const expand = expansions(principal, query["expand[]"]);
    const { deposits, hasMore, related } = await this.database.tenantTx(principal, async (tx) => {
      const result = await listDeposits(tx, {
        ...commonFilters(query),
        startingAfter: optionalId("dep", query.starting_after),
        status: query.status,
        customerId: optionalId("cus", query.customer),
        depositAddressId: optionalId("addr", query.deposit_address),
        exceptionId: optionalId("exc", query.exception),
      });
      return { ...result, related: await loadRelated(tx, result.deposits, expand) };
    });
    return page(
      deposits.map((deposit) => toDepositResponse(deposit, related, expand)),
      hasMore,
    );
  }

  async depositTotals(
    principal: Principal,
    query: RouteInput<typeof listDepositTotals>["query"],
  ): Promise<RouteOutput<typeof listDepositTotals>> {
    const { interval } = query;
    if (interval !== undefined) {
      const maxDays = DEPOSIT_TOTAL_MAX_DAYS[interval];
      const end = query["created[lt]"] ?? new Date();
      if (end.getTime() - query["created[gte]"].getTime() > maxDays * 86_400_000) {
        const message = `With interval=${interval}, the period can span at most ${maxDays} days.`;
        throw new ApiError("validation_failed", message, {
          errors: [{ field: "query.created[gte]", code: "invalid_value", message }],
        });
      }
    }
    const totals = await this.database.tenantTx(principal, (tx) =>
      sumDeposits(tx, {
        createdGte: query["created[gte]"],
        createdLt: query["created[lt]"],
        destinationId: optionalId("dst", query.destination),
        interval,
      }),
    );
    return {
      object: "list",
      data: totals.map((total) => ({
        object: "deposit_total",
        asset: toAssetRef(total.asset),
        status: total.status,
        interval_start: total.intervalStart?.toISOString() ?? null,
        count: total.count,
        ...money(total.amount, total.asset),
      })),
    };
  }

  async getDeposit(
    principal: Principal,
    id: string,
    query: RouteInput<typeof getDeposit>["query"],
  ): Promise<DepositResponse> {
    const expand = expansions(principal, query["expand[]"]);
    const found = await this.database.tenantTx(principal, async (tx) => {
      const deposit = await findDeposit(tx, id);
      return deposit === undefined ? undefined : { deposit, related: await loadRelated(tx, [deposit], expand) };
    });
    if (found === undefined) throw new ApiError("resource_not_found", "No deposit with this ID.");
    return toDepositResponse(found.deposit, found.related, expand);
  }

  async listOutflows(principal: Principal, query: OutflowQuery): Promise<RouteOutput<typeof listOutflowsRoute>> {
    const expand = expansions(principal, query["expand[]"]);
    const { outflows, hasMore, related } = await this.database.tenantTx(principal, async (tx) => {
      const result = await listOutflows(tx, {
        ...commonFilters(query),
        startingAfter: optionalId("out", query.starting_after),
        kind: query.kind,
        classificationStatus: query.classification_status,
      });
      return { ...result, related: await loadRelated(tx, result.outflows, expand) };
    });
    return page(
      outflows.map((outflow) => toOutflowResponse(outflow, related, expand)),
      hasMore,
    );
  }

  async getOutflow(
    principal: Principal,
    id: string,
    query: RouteInput<typeof getOutflow>["query"],
  ): Promise<OutflowResponse> {
    const expand = expansions(principal, query["expand[]"]);
    const found = await this.database.tenantTx(principal, async (tx) => {
      const outflow = await findOutflow(tx, id);
      return outflow === undefined ? undefined : { outflow, related: await loadRelated(tx, [outflow], expand) };
    });
    if (found === undefined) throw new ApiError("resource_not_found", "No outflow with this ID.");
    return toOutflowResponse(found.outflow, found.related, expand);
  }
}
