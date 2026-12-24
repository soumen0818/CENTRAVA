import {
  ApiKeySchema,
  DEPOSIT_STATUSES,
  DepositSchema,
  DestinationSchema,
  EXCEPTION_STATUSES,
  EXCEPTION_TYPES,
  ExceptionSchema,
  IndexerStatusSchema,
  RECONCILIATION_RUN_STATUSES,
  RECONCILIATION_STATUS_REASONS,
  WEBHOOK_DELIVERY_STATUSES,
  WEBHOOK_ENDPOINT_STATUSES,
} from "@centrava/schemas";
import { STATUS_VOCABULARY } from "@centrava/ui";
import { describe, expect, it } from "vitest";
import { EXCEPTION_TYPES as TYPE_TEXTS } from "./exception-types";
import { STATUS_REASONS } from "./reconciliation-texts";

// The dashboard's status labels (packages/ui/src/status.ts) must cover exactly the values the
// API can return: a new API status without a label, or a label for a value that no longer
// exists, fails here.
describe("status vocabulary matches the API", () => {
  it.each([
    ["deposit", DEPOSIT_STATUSES],
    ["reconciliation", DepositSchema.shape.reconciliation_status.options],
    ["reconciliationRun", RECONCILIATION_RUN_STATUSES],
    ["severity", ExceptionSchema.shape.severity.options],
    ["exception", EXCEPTION_STATUSES],
    ["webhookDelivery", WEBHOOK_DELIVERY_STATUSES],
    ["webhookEndpoint", WEBHOOK_ENDPOINT_STATUSES],
    ["apiKey", ApiKeySchema.shape.status.options],
    ["destination", DestinationSchema.shape.status.options],
    ["indexer", IndexerStatusSchema.shape.status.options],
  ] as const)("%s", (kind, apiValues) => {
    expect(Object.keys(STATUS_VOCABULARY[kind]).sort()).toEqual([...apiValues].sort());
  });

  it("explains every exception type and every reason a run has no result", () => {
    expect(Object.keys(TYPE_TEXTS).sort()).toEqual([...EXCEPTION_TYPES].sort());
    expect(Object.keys(STATUS_REASONS).sort()).toEqual([...RECONCILIATION_STATUS_REASONS].sort());
  });
});
