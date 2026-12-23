// The ledger, read-only (P5-T10): journal entries with postings, and balances summed from postings.
import { parsePublicId, toPublicId, type Uuid } from "@centrava/core";
import {
  type AppDatabase,
  customerBalances,
  destinationBalances,
  findCustomer,
  findJournalEntry,
  listJournalEntries,
} from "@centrava/db";
import {
  DEFAULT_PAGE_SIZE,
  type listBalances,
  type listCustomerBalances,
  type listJournalEntries as listRoute,
  type RouteInput,
  type RouteOutput,
} from "@centrava/schemas";
import { Inject, Injectable } from "@nestjs/common";
import type { Principal } from "../auth/principal.js";
import { customerNotFound } from "../customers/customers.service.js";
import { APP_DATABASE } from "../database/database.module.js";
import { ApiError } from "../http/api-error.js";
import { type JournalEntryResponse, money, toAssetRef, toJournalEntryResponse } from "./ledger-responses.js";

const optionalId = <P extends "dep" | "out" | "je" | "dst" | "ast">(prefix: P, id: string | undefined) =>
  id === undefined ? undefined : parsePublicId(prefix, id);

@Injectable()
export class LedgerService {
  constructor(@Inject(APP_DATABASE) private readonly database: AppDatabase) {}

  async listEntries(
    principal: Principal,
    query: RouteInput<typeof listRoute>["query"],
  ): Promise<RouteOutput<typeof listRoute>> {
    const deposit = optionalId("dep", query.deposit);
    const outflow = optionalId("out", query.outflow);
    // Both name one source; asking for two different ones matches nothing.
    if (deposit !== undefined && outflow !== undefined) {
      return { object: "list", data: [], has_more: false, next_cursor: null };
    }
    const page = await this.database.tenantTx(principal, (tx) =>
      listJournalEntries(tx, {
        limit: query.limit ?? DEFAULT_PAGE_SIZE,
        startingAfter: optionalId("je", query.starting_after),
        type: query.type,
        sourceId: deposit ?? outflow,
        createdGte: query["created[gte]"],
        createdLt: query["created[lt]"],
        ledgerGte: query["ledger[gte]"],
        ledgerLt: query["ledger[lt]"],
      }),
    );
    const data = page.entries.map(toJournalEntryResponse);
    return {
      object: "list",
      data,
      has_more: page.hasMore,
      next_cursor: page.hasMore ? (data.at(-1)?.id ?? null) : null,
    };
  }

  async getEntry(principal: Principal, id: string): Promise<JournalEntryResponse> {
    const entry = await this.database.tenantTx(principal, (tx) => findJournalEntry(tx, id));
    if (entry === undefined) throw new ApiError("resource_not_found", "No journal entry with this ID.");
    return toJournalEntryResponse(entry);
  }

  async destinationBalances(
    principal: Principal,
    query: RouteInput<typeof listBalances>["query"],
  ): Promise<RouteOutput<typeof listBalances>> {
    const rows = await this.database.tenantTx(principal, (tx) =>
      destinationBalances(tx, {
        destinationId: optionalId("dst", query.destination),
        assetId: optionalId("ast", query.asset),
        asOfLedger: query.as_of_ledger,
      }),
    );
    return {
      object: "list",
      data: rows.map((row) => ({
        object: "destination_balance",
        destination: toPublicId("dst", row.destinationId as Uuid),
        asset: toAssetRef(row.asset),
        holdings: money(row.vaultHoldings, row.asset),
        // Suspense is a credit-normal account: money held for someone shows as a positive amount.
        suspense: money(-row.suspense, row.asset),
        unclassified_outflow: money(row.unclassifiedOutflow, row.asset),
        as_of_ledger: query.as_of_ledger ?? null,
      })),
    };
  }

  async customerBalances(
    principal: Principal,
    customerId: string,
    query: RouteInput<typeof listCustomerBalances>["query"],
  ): Promise<RouteOutput<typeof listCustomerBalances>> {
    const rows = await this.database.tenantTx(principal, async (tx) => {
      if ((await findCustomer(tx, customerId)) === undefined) return undefined;
      return customerBalances(tx, customerId, query.as_of_ledger);
    });
    if (rows === undefined) throw customerNotFound();
    const customer = toPublicId("cus", customerId as Uuid);
    return {
      object: "list",
      data: rows.map((row) => ({
        object: "balance",
        customer,
        asset: toAssetRef(row.asset),
        // Customer liability is credit-normal: what the business owes shows as a positive amount.
        ...money(-row.sum, row.asset),
        as_of_ledger: query.as_of_ledger ?? null,
      })),
    };
  }
}
