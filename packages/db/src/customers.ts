// Customers and deposit addresses for the API (P5-T09, data-model.md §4.3), run inside `tenantTx`
// as centrava_app: row-level security limits every statement to the principal's organization and
// environment. Nothing is ever deleted: customers are archived, addresses disabled, and a routing
// ID is never given out twice on a destination (UNIQUE (destination_id, routing_id)).
import { and, desc, eq, inArray, lt, type SQL, sql } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import { customers, depositAddresses, destinations } from "./schema/index.js";
import type { Environment, Tx } from "./tenant.js";

export type CustomerStatus = (typeof customers.$inferSelect)["status"];

export interface CustomerRecord {
  id: string;
  environment: Environment;
  externalRef: string;
  displayName: string | null;
  metadata: Record<string, unknown>;
  status: CustomerStatus;
  createdAt: Date;
  updatedAt: Date;
}

const CUSTOMER = {
  id: customers.id,
  environment: customers.environment,
  externalRef: customers.externalRef,
  displayName: customers.displayName,
  metadata: customers.metadata,
  status: customers.status,
  createdAt: customers.createdAt,
  updatedAt: customers.updatedAt,
};

export interface NewCustomer {
  id: string;
  orgId: string;
  environment: Environment;
  externalRef: string;
  displayName: string | null;
  metadata: Record<string, string>;
}

/** Stores a customer; undefined when the tenant already has one with this `external_ref`. */
export async function insertCustomer(tx: Tx, customer: NewCustomer): Promise<CustomerRecord | undefined> {
  const [row] = await tx
    .insert(customers)
    .values(customer)
    .onConflictDoNothing({ target: [customers.orgId, customers.environment, customers.externalRef] })
    .returning(CUSTOMER);
  return row;
}

/** A page of the tenant's customers, newest first; optionally the one with an `external_ref`. */
export async function listCustomers(
  tx: Tx,
  options: { limit: number; startingAfter?: string | undefined; externalRef?: string | undefined },
): Promise<{ customers: CustomerRecord[]; hasMore: boolean }> {
  const conditions: SQL[] = [];
  if (options.startingAfter !== undefined) conditions.push(lt(customers.id, options.startingAfter));
  if (options.externalRef !== undefined) conditions.push(eq(customers.externalRef, options.externalRef));
  const rows = await tx
    .select(CUSTOMER)
    .from(customers)
    .where(and(...conditions))
    .orderBy(desc(customers.id))
    .limit(options.limit + 1);
  return { customers: rows.slice(0, options.limit), hasMore: rows.length > options.limit };
}

/** One customer of the tenant; `lock` holds its row until the transaction ends. */
export async function findCustomer(
  tx: Tx,
  id: string,
  options: { lock?: boolean } = {},
): Promise<CustomerRecord | undefined> {
  const query = tx.select(CUSTOMER).from(customers).where(eq(customers.id, id)).limit(1);
  const [row] = options.lock === true ? await query.for("update") : await query;
  return row;
}

/** The tenant's customers with these IDs, by ID (unknown IDs are left out). One query for a page's `expand[]`. */
export async function loadCustomers(tx: Tx, ids: string[]): Promise<Map<string, CustomerRecord>> {
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select(CUSTOMER)
    .from(customers)
    .where(inArray(customers.id, [...new Set(ids)]));
  return new Map(rows.map((row) => [row.id, row]));
}

/** Changes what centrava_app may change (never `external_ref`); returns the customer after. */
export async function updateCustomer(
  tx: Tx,
  id: string,
  changes: {
    displayName?: string | null | undefined;
    metadata?: Record<string, string> | undefined;
    status?: CustomerStatus | undefined;
  },
): Promise<CustomerRecord | undefined> {
  const set: PgUpdateSetSource<typeof customers> = { updatedAt: sql`now()` };
  if (changes.displayName !== undefined) set.displayName = changes.displayName;
  if (changes.metadata !== undefined) set.metadata = changes.metadata;
  if (changes.status !== undefined) set.status = changes.status;
  const [row] = await tx.update(customers).set(set).where(eq(customers.id, id)).returning(CUSTOMER);
  return row;
}

export type RoutingStrategyColumn = (typeof depositAddresses.$inferSelect)["strategy"];
export type DepositAddressStatus = (typeof depositAddresses.$inferSelect)["status"];

export interface DepositAddressRecord {
  id: string;
  environment: Environment;
  /** The destination's network. */
  network: (typeof destinations.$inferSelect)["network"];
  customerId: string;
  destinationId: string;
  strategy: RoutingStrategyColumn;
  routingId: bigint;
  encodedAddress: string;
  memoType: string | null;
  memoValue: string | null;
  encodingVersion: number;
  status: DepositAddressStatus;
  createdAt: Date;
  disabledAt: Date | null;
}

const ADDRESS = {
  id: depositAddresses.id,
  environment: depositAddresses.environment,
  customerId: depositAddresses.customerId,
  destinationId: depositAddresses.destinationId,
  strategy: depositAddresses.strategy,
  routingId: depositAddresses.routingId,
  encodedAddress: depositAddresses.encodedAddress,
  memoType: depositAddresses.memoType,
  memoValue: depositAddresses.memoValue,
  encodingVersion: depositAddresses.encodingVersion,
  status: depositAddresses.status,
  createdAt: depositAddresses.createdAt,
  disabledAt: depositAddresses.disabledAt,
};

const ADDRESS_ROW = { ...ADDRESS, network: destinations.network };

/** Addresses with their destination's network (row-level security applies to both tables). */
const selectAddresses = (tx: Tx) =>
  tx
    .select(ADDRESS_ROW)
    .from(depositAddresses)
    .innerJoin(destinations, eq(destinations.id, depositAddresses.destinationId));

/** The active address of a customer on a destination with a strategy, if any. */
export async function findActiveDepositAddress(
  tx: Tx,
  key: { customerId: string; destinationId: string; strategy: RoutingStrategyColumn },
): Promise<DepositAddressRecord | undefined> {
  const [row] = await selectAddresses(tx)
    .where(
      and(
        eq(depositAddresses.customerId, key.customerId),
        eq(depositAddresses.destinationId, key.destinationId),
        eq(depositAddresses.strategy, key.strategy),
        eq(depositAddresses.status, "active"),
      ),
    )
    .limit(1);
  return row;
}

export interface NewDepositAddress {
  id: string;
  /** The destination's network (not stored: it comes from the destination). */
  network: DepositAddressRecord["network"];
  orgId: string;
  environment: Environment;
  customerId: string;
  destinationId: string;
  strategy: RoutingStrategyColumn;
  routingId: bigint;
  encodedAddress: string;
  memoType: "id" | null;
  memoValue: string | null;
  encodingVersion: number;
}

export type DepositAddressInsert =
  | { readonly outcome: "created"; readonly address: DepositAddressRecord }
  /** Another request created the customer's active address first (it is returned). */
  | { readonly outcome: "existing"; readonly address: DepositAddressRecord }
  /** The routing ID is already used on this destination: draw another one. */
  | { readonly outcome: "routing_id_taken" };

/**
 * Inserts a deposit address. Both unique keys are handled without failing the transaction
 * (`ON CONFLICT DO NOTHING`): if a concurrent request already gave the customer an active address
 * on this destination and strategy, that one is returned; otherwise the routing ID was taken.
 */
export async function insertDepositAddress(tx: Tx, address: NewDepositAddress): Promise<DepositAddressInsert> {
  const { network, ...values } = address;
  const [row] = await tx.insert(depositAddresses).values(values).onConflictDoNothing().returning(ADDRESS);
  if (row !== undefined) return { outcome: "created", address: { ...row, network } };
  const active = await findActiveDepositAddress(tx, address);
  return active === undefined ? { outcome: "routing_id_taken" } : { outcome: "existing", address: active };
}

/** A page of the tenant's deposit addresses, newest first, optionally of one customer or destination. */
export async function listDepositAddresses(
  tx: Tx,
  options: {
    limit: number;
    startingAfter?: string | undefined;
    customerId?: string | undefined;
    destinationId?: string | undefined;
    /** Exact encoded address (W…, M…, or the shared G… of memo addresses). */
    encodedAddress?: string | undefined;
  },
): Promise<{ addresses: DepositAddressRecord[]; hasMore: boolean }> {
  const conditions: SQL[] = [];
  if (options.startingAfter !== undefined) conditions.push(lt(depositAddresses.id, options.startingAfter));
  if (options.customerId !== undefined) conditions.push(eq(depositAddresses.customerId, options.customerId));
  if (options.destinationId !== undefined) conditions.push(eq(depositAddresses.destinationId, options.destinationId));
  if (options.encodedAddress !== undefined)
    conditions.push(eq(depositAddresses.encodedAddress, options.encodedAddress));
  const rows = await selectAddresses(tx)
    .where(and(...conditions))
    .orderBy(desc(depositAddresses.id))
    .limit(options.limit + 1);
  return { addresses: rows.slice(0, options.limit), hasMore: rows.length > options.limit };
}

export async function findDepositAddress(tx: Tx, id: string): Promise<DepositAddressRecord | undefined> {
  const [row] = await selectAddresses(tx).where(eq(depositAddresses.id, id)).limit(1);
  return row;
}

/**
 * Disables the address if it is active. Returns it (unchanged if it was already disabled) and
 * whether this call disabled it; undefined if the tenant has no such address. Payments to a
 * disabled address go to suspense with an exception; its routing ID is never reused.
 */
export async function disableDepositAddress(
  tx: Tx,
  id: string,
  disabledBy: string,
): Promise<{ address: DepositAddressRecord; disabled: boolean } | undefined> {
  const [row] = await tx
    .update(depositAddresses)
    .set({ status: "disabled", disabledAt: sql`now()`, disabledBy })
    .where(and(eq(depositAddresses.id, id), eq(depositAddresses.status, "active")))
    .returning({ id: depositAddresses.id });
  const current = await findDepositAddress(tx, id);
  return current === undefined ? undefined : { address: current, disabled: row !== undefined };
}
