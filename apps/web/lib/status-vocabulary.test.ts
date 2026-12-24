import {
  ApiKeySchema,
  DEPOSIT_STATUSES,
  DepositSchema,
  DestinationSchema,
  EXCEPTION_STATUSES,
  IndexerStatusSchema,
  WEBHOOK_DELIVERY_STATUSES,
  WEBHOOK_ENDPOINT_STATUSES,
} from "@centrava/schemas";
import { STATUS_VOCABULARY } from "@centrava/ui";
import { describe, expect, it } from "vitest";

// The dashboard's status labels (packages/ui/src/status.ts) must cover exactly the values the
// API can return: a new API status without a label, or a label for a value that no longer
// exists, fails here.
describe("status vocabulary matches the API", () => {
  it.each([
    ["deposit", DEPOSIT_STATUSES],
    ["reconciliation", DepositSchema.shape.reconciliation_status.options],
    ["exception", EXCEPTION_STATUSES],
    ["webhookDelivery", WEBHOOK_DELIVERY_STATUSES],
    ["webhookEndpoint", WEBHOOK_ENDPOINT_STATUSES],
    ["apiKey", ApiKeySchema.shape.status.options],
    ["destination", DestinationSchema.shape.status.options],
    ["indexer", IndexerStatusSchema.shape.status.options],
  ] as const)("%s", (kind, apiValues) => {
    expect(Object.keys(STATUS_VOCABULARY[kind]).sort()).toEqual([...apiValues].sort());
  });
});
