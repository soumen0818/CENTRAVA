// Every route of the public API, in the order they appear in the reference. The API refuses to
// start a route that is not listed here, and every route listed here must be mounted (meta-test).
import type { RouteContract } from "../contract/route.js";
import { createApiKey, listApiKeys, revokeApiKey } from "./api-keys.js";
import { listAuditLogs } from "./audit-logs.js";
import { createCustomer, getCustomer, listCustomers, updateCustomer } from "./customers.js";
import {
  createDepositAddress,
  disableDepositAddress,
  getDepositAddress,
  listDepositAddresses,
  sendTestDeposit,
} from "./deposit-addresses.js";
import { getDeposit, listDeposits, listDepositTotals } from "./deposits.js";
import {
  allowDestinationAsset,
  createDestination,
  disallowDestinationAsset,
  getDestination,
  listDestinations,
  updateDestination,
} from "./destinations.js";
import { getEvent, listEvents } from "./events.js";
import { getException, listExceptions, updateException } from "./exceptions.js";
import { getHealth, getReadiness } from "./health.js";
import { getIndexerStatus } from "./indexer.js";
import { getJournalEntry, listBalances, listCustomerBalances, listJournalEntries } from "./ledger.js";
import {
  cancelInvitation,
  createInvitation,
  getMember,
  listInvitations,
  listMembers,
  removeMember,
  updateMember,
} from "./members.js";
import { getOrganization, listAssets, updateOrganization } from "./organization.js";
import { getOutflow, listOutflows } from "./outflows.js";
import { createReconciliationRun, getReconciliationRun, listReconciliationRuns } from "./reconciliation-runs.js";
import {
  getWebhookDelivery,
  listWebhookDeliveries,
  retryWebhookDelivery,
  retryWebhookEndpointDeliveries,
} from "./webhook-deliveries.js";
import {
  createWebhookEndpoint,
  deleteWebhookEndpoint,
  getWebhookEndpoint,
  listWebhookEndpoints,
  rotateWebhookEndpointSecret,
  testWebhookEndpoint,
  updateWebhookEndpoint,
} from "./webhook-endpoints.js";
import { getAuthContext } from "./whoami.js";

export {
  ApiKeyListSchema,
  ApiKeySchema,
  CreatedApiKeySchema,
  createApiKey,
  listApiKeys,
  revokeApiKey,
} from "./api-keys.js";
export { AuditLogListSchema, AuditLogSchema, listAuditLogs } from "./audit-logs.js";
export {
  CustomerListSchema,
  CustomerSchema,
  createCustomer,
  getCustomer,
  listCustomers,
  MAX_METADATA_BYTES,
  MAX_METADATA_KEYS,
  updateCustomer,
} from "./customers.js";
export {
  createDepositAddress,
  DepositAddressListSchema,
  DepositAddressSchema,
  disableDepositAddress,
  getDepositAddress,
  listDepositAddresses,
  ROUTING_STRATEGIES,
  sendTestDeposit,
  TestDepositSchema,
} from "./deposit-addresses.js";
export {
  DEPOSIT_STATUSES,
  DEPOSIT_TOTAL_MAX_DAYS,
  DepositListSchema,
  DepositSchema,
  DepositTotalListSchema,
  DepositTotalSchema,
  EvidenceSchema,
  getDeposit,
  listDeposits,
  listDepositTotals,
} from "./deposits.js";
export {
  allowDestinationAsset,
  createDestination,
  DestinationListSchema,
  DestinationSchema,
  disallowDestinationAsset,
  getDestination,
  listDestinations,
  MAX_DESTINATIONS,
  updateDestination,
} from "./destinations.js";
export { EVENT_TYPES, EventListSchema, EventSchema, getEvent, listEvents } from "./events.js";
export {
  EXCEPTION_STATUSES,
  EXCEPTION_TYPES,
  ExceptionListSchema,
  ExceptionSchema,
  getException,
  listExceptions,
  updateException,
} from "./exceptions.js";
export { getHealth, getReadiness, HealthSchema, ReadinessSchema } from "./health.js";
export { getIndexerStatus, INDEXER_MAX_LAG_LEDGERS, IndexerStatusSchema } from "./indexer.js";
export {
  CustomerBalanceListSchema,
  CustomerBalanceSchema,
  DestinationBalanceListSchema,
  DestinationBalanceSchema,
  getJournalEntry,
  JOURNAL_ENTRY_TYPES,
  JournalEntryListSchema,
  JournalEntrySchema,
  LEDGER_ACCOUNT_TYPES,
  listBalances,
  listCustomerBalances,
  listJournalEntries,
} from "./ledger.js";
export {
  cancelInvitation,
  createInvitation,
  getMember,
  INVITATION_STATUSES,
  INVITATION_TTL_DAYS,
  InvitationListSchema,
  InvitationSchema,
  listInvitations,
  listMembers,
  MAX_INVITATIONS_PER_DAY,
  MAX_OPEN_INVITATIONS,
  MemberListSchema,
  MemberSchema,
  removeMember,
  updateMember,
} from "./members.js";
export {
  AssetListSchema,
  AssetSchema,
  getOrganization,
  listAssets,
  NETWORKS,
  OrganizationSchema,
  updateOrganization,
} from "./organization.js";
export { getOutflow, listOutflows, OutflowListSchema, OutflowSchema } from "./outflows.js";
export {
  createReconciliationRun,
  getReconciliationRun,
  listReconciliationRuns,
  MAX_RECONCILIATION_SCOPE,
  MAX_RUNNING_RECONCILIATIONS,
  RECONCILIATION_RUN_STATUSES,
  RECONCILIATION_STATUS_REASONS,
  ReconciliationAssetCheckSchema,
  ReconciliationItemSchema,
  ReconciliationRunListSchema,
  ReconciliationRunSchema,
  ReconciliationRunWithResultsSchema,
} from "./reconciliation-runs.js";
export {
  getWebhookDelivery,
  listWebhookDeliveries,
  MAX_BULK_RETRY,
  retryWebhookDelivery,
  retryWebhookEndpointDeliveries,
  WEBHOOK_DELIVERY_STATUSES,
  WebhookAttemptSchema,
  WebhookDeliveryListSchema,
  WebhookDeliveryRetrySchema,
  WebhookDeliverySchema,
  WebhookDeliveryWithAttemptsSchema,
} from "./webhook-deliveries.js";
export {
  createWebhookEndpoint,
  deleteWebhookEndpoint,
  getWebhookEndpoint,
  listWebhookEndpoints,
  MAX_SECRET_OVERLAP_HOURS,
  MAX_WEBHOOK_ENDPOINTS,
  rotateWebhookEndpointSecret,
  testWebhookEndpoint,
  updateWebhookEndpoint,
  WEBHOOK_ENDPOINT_STATUSES,
  WebhookEndpointListSchema,
  WebhookEndpointSchema,
  WebhookEndpointWithSecretSchema,
  WebhookPingSchema,
} from "./webhook-endpoints.js";
export { AuthContextSchema, getAuthContext } from "./whoami.js";

export const ROUTES: readonly RouteContract[] = [
  getAuthContext,
  getOrganization,
  updateOrganization,
  listAssets,
  listMembers,
  getMember,
  updateMember,
  removeMember,
  createInvitation,
  listInvitations,
  cancelInvitation,
  createDestination,
  listDestinations,
  getDestination,
  updateDestination,
  allowDestinationAsset,
  disallowDestinationAsset,
  createCustomer,
  listCustomers,
  getCustomer,
  updateCustomer,
  listCustomerBalances,
  createDepositAddress,
  listDepositAddresses,
  getDepositAddress,
  disableDepositAddress,
  sendTestDeposit,
  listDeposits,
  listDepositTotals,
  getDeposit,
  listOutflows,
  getOutflow,
  listBalances,
  listJournalEntries,
  getJournalEntry,
  createReconciliationRun,
  listReconciliationRuns,
  getReconciliationRun,
  listExceptions,
  getException,
  updateException,
  listEvents,
  getEvent,
  createWebhookEndpoint,
  listWebhookEndpoints,
  getWebhookEndpoint,
  updateWebhookEndpoint,
  deleteWebhookEndpoint,
  rotateWebhookEndpointSecret,
  testWebhookEndpoint,
  listWebhookDeliveries,
  getWebhookDelivery,
  retryWebhookDelivery,
  retryWebhookEndpointDeliveries,
  getIndexerStatus,
  createApiKey,
  listApiKeys,
  revokeApiKey,
  listAuditLogs,
  getHealth,
  getReadiness,
];

/** Reference sections, in order, with the description shown at the top of each. */
export const ROUTE_TAGS: readonly { name: string; description: string }[] = [
  {
    name: "Authentication",
    description:
      "Send an API key as `Authorization: Bearer ck_test_…` (server to server). The dashboard uses a session cookie and `Centrava-Environment`. Sign-up, sign-in and sessions live under `/v1/auth` and follow Better Auth's protocol; they are not listed here.",
  },
  {
    name: "Organization",
    description: "The organization the credentials belong to, its settings, and the asset catalogue of its network.",
  },
  {
    name: "Members",
    description:
      "People in the organization, their roles, and invitations. Managed from the dashboard by owners and admins; an invitee accepts through `/v1/auth/organization/accept-invitation`.",
  },
  {
    name: "Destinations",
    description:
      "On-chain addresses the organization receives deposits on (vault contracts), and which tokens each accepts.",
  },
  { name: "Customers", description: "Your users, identified by your own `external_ref`." },
  {
    name: "Deposit addresses",
    description: "Addresses your customers pay to; each payment is attributed to the customer through the address.",
  },
  {
    name: "Deposits",
    description:
      "Tokens that arrived at your destinations, recorded from the chain with their evidence and attribution. Read-only.",
  },
  {
    name: "Outflows",
    description: "Tokens that left your destinations. Centrava records them; it never moves funds. Read-only.",
  },
  {
    name: "Ledger",
    description:
      "The double-entry ledger: journal entries with their postings, and balances summed from postings. Read-only; amounts are raw integer units as strings.",
  },
  {
    name: "Reconciliation",
    description:
      "Proof that the ledger matches the network: each run compares what your destinations hold on-chain with the ledger, to the last unit.",
  },
  {
    name: "Exceptions",
    description:
      "Problems a person must look at (an unmatched deposit, a clawback, a reconciliation difference), with their resolution trail.",
  },
  {
    name: "Events",
    description: "The event log: every event your webhooks are sent, kept for polling and catching up.",
  },
  {
    name: "Webhook endpoints",
    description:
      "Where Centrava sends events, signed with Standard Webhooks. The signing secret is shown only when it is made (creation and rotation).",
  },
  {
    name: "Webhook deliveries",
    description:
      "The delivery log: each event sent to each endpoint, with every attempt. Retry one delivery, or all of an endpoint's failed deliveries after fixing its receiver.",
  },
  {
    name: "Indexer",
    description: "How far Centrava has read the network, for explaining a payment that has not shown up yet.",
  },
  {
    name: "API keys",
    description:
      "Keys for server-to-server calls. Managed from the dashboard (a signed-in member), never with another key.",
  },
  {
    name: "Audit log",
    description:
      "Who did what in the organization: sign-in security, members, keys, destinations and other sensitive actions. Owners and admins, from the dashboard.",
  },
  { name: "Health", description: "Probes for load balancers and orchestrators." },
];
