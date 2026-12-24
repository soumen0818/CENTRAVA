// ⌘K "paste anything" (design-system §9 CommandMenu): a pasted public ID, transaction hash or
// Stellar address jumps straight to the right page. IDs and hashes resolve locally; addresses
// need a look-up in the API (which customer owns this W…?), described by `lookup`.
import { type Client, listDepositAddresses, listDestinations } from "@centrava/sdk/api";
import type { EnvironmentName } from "./navigation";
import { shellPath } from "./navigation";

export type Jump =
  | { readonly kind: "page"; readonly label: string; readonly href: string }
  | {
      readonly kind: "lookup";
      readonly label: string;
      readonly target: "deposit-address" | "destination";
      readonly value: string;
    };

const PUBLIC_ID = /^([a-z]{2,4})_([0-9a-z]{26})$/;
const TX_HASH = /^[0-9a-f]{64}$/i;
const MUXED_OR_W = /^[MW][A-Z2-7]{68}$/;
const ACCOUNT = /^G[A-Z2-7]{55}$/;
const CONTRACT = /^C[A-Z2-7]{55}$/;

/** Public ID prefix → the page that shows it (ux §2 sitemap). */
const ID_PAGES: Record<string, { label: string; path: (id: string) => string }> = {
  dep: { label: "deposit", path: (id) => `deposits/${id}` },
  cus: { label: "customer", path: (id) => `customers/${id}` },
  out: { label: "outflow", path: (id) => `outflows/${id}` },
  rec: { label: "reconciliation run", path: (id) => `reconciliation/${id}` },
  exc: { label: "exception", path: (id) => `exceptions/${id}` },
  dst: { label: "destination", path: (id) => `developers/destinations/${id}` },
  we: { label: "webhook endpoint", path: (id) => `developers/webhooks/${id}` },
  evt: { label: "event", path: (id) => `developers/events/${id}` },
  addr: { label: "deposits to this address", path: (id) => `deposits?deposit_address=${id}` },
};

/** The page of a record inside an organization and environment, or null when there is none. */
export function recordPath(id: string): string | null {
  const prefix = PUBLIC_ID.exec(id)?.[1];
  return prefix === undefined ? null : (ID_PAGES[prefix]?.path(id) ?? null);
}

export function resolveJump(raw: string, org: string, environment: EnvironmentName): Jump | null {
  const query = raw.trim();
  const id = PUBLIC_ID.exec(query);
  if (id?.[1] !== undefined) {
    const page = ID_PAGES[id[1]];
    if (page === undefined) return null;
    return { kind: "page", label: `Open ${page.label} ${query}`, href: shellPath(org, environment, page.path(query)) };
  }
  if (TX_HASH.test(query)) {
    const hash = query.toLowerCase();
    return {
      kind: "page",
      label: `Deposits in transaction ${hash.slice(0, 8)}…`,
      href: shellPath(org, environment, `deposits?transaction_hash=${hash}`),
    };
  }
  const short = `${query.slice(0, 4)}…${query.slice(-4)}`;
  if (MUXED_OR_W.test(query)) {
    return { kind: "lookup", label: `Find the customer for ${short}`, target: "deposit-address", value: query };
  }
  // A G… address is either a destination account (memo routing: shared by many customers) or a
  // customer's own deposit account; a C… address is a destination contract.
  if (ACCOUNT.test(query) || CONTRACT.test(query)) {
    return { kind: "lookup", label: `Find ${short}`, target: "destination", value: query };
  }
  return null;
}

/** The largest page the API returns. */
const PAGE_LIMIT = "100";

interface ApiResult<T> {
  readonly data?: T | undefined;
  readonly error?: unknown;
  readonly response?: Response;
}

/**
 * The generated client returns errors instead of throwing. "Nothing matches" must never hide an
 * outage, so only 403 (the member may not read this) counts as no result; the rest throws.
 */
function pageOf<T>({ data, response }: ApiResult<T>): T | null {
  if (data !== undefined) return data;
  if (response?.status === 403) return null;
  throw new Error(`look-up failed (${response?.status ?? "no response"})`);
}

async function findDestination(client: Client, address: string): Promise<string | null> {
  let after: string | undefined;
  for (;;) {
    const page = pageOf(
      await listDestinations({ client, query: { limit: PAGE_LIMIT, ...(after ? { starting_after: after } : {}) } }),
    );
    if (page === null) return null;
    const found = page.data.find((destination) => destination.address === address);
    if (found) return found.id;
    after = page.data.at(-1)?.id;
    if (!page.has_more || after === undefined) return null;
  }
}

/**
 * Where a pasted address leads in this organization and environment: its destination, or the
 * customer that owns the deposit address. Null when nothing here matches; throws if the API fails.
 */
export async function lookupJump(
  jump: Extract<Jump, { kind: "lookup" }>,
  client: Client,
  org: string,
  environment: EnvironmentName,
): Promise<string | null> {
  if (jump.target === "destination") {
    const id = await findDestination(client, jump.value);
    if (id !== null) return shellPath(org, environment, `developers/destinations/${id}`);
    if (!ACCOUNT.test(jump.value)) return null;
  }
  const matches =
    pageOf(await listDepositAddresses({ client, query: { address: jump.value, limit: "2" } }))?.data ?? [];
  const [first] = matches;
  if (first === undefined) return null;
  // One owner: open the customer. Several share it (memo routing): it is their destination's address.
  return matches.length === 1
    ? shellPath(org, environment, `customers/${first.customer}`)
    : shellPath(org, environment, `developers/destinations/${first.destination}`);
}
