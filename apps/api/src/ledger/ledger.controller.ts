import { parsePublicId } from "@centrava/core";
import {
  getJournalEntry,
  listBalances,
  listCustomerBalances,
  listJournalEntries,
  type RouteInput,
  type RouteOutput,
} from "@centrava/schemas";
import { Controller } from "@nestjs/common";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { Input, Route } from "../http/route.js";
import { LedgerService } from "./ledger.service.js";

@Controller()
export class LedgerController {
  constructor(private readonly ledger: LedgerService) {}

  @Route(listJournalEntries)
  listEntries(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof listJournalEntries>,
  ): Promise<RouteOutput<typeof listJournalEntries>> {
    return this.ledger.listEntries(principal, input.query);
  }

  @Route(getJournalEntry)
  getEntry(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof getJournalEntry>,
  ): Promise<RouteOutput<typeof getJournalEntry>> {
    return this.ledger.getEntry(principal, parsePublicId("je", input.params.id));
  }

  @Route(listBalances)
  listBalances(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof listBalances>,
  ): Promise<RouteOutput<typeof listBalances>> {
    return this.ledger.destinationBalances(principal, input.query);
  }

  @Route(listCustomerBalances)
  listCustomerBalances(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof listCustomerBalances>,
  ): Promise<RouteOutput<typeof listCustomerBalances>> {
    return this.ledger.customerBalances(principal, parsePublicId("cus", input.params.id), input.query);
  }
}
