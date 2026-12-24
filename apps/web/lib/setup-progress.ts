// Onboarding progress (ux §3.1), read from the API every time: nothing about it is stored, so it
// survives a reload, continues on another device, and also ticks steps done through the API.
import {
  type Client,
  type Customer,
  type Deposit,
  type DepositAddress,
  type Destination,
  getCustomer,
  listCustomers,
  listDepositAddresses,
  listDeposits,
  listDestinations,
} from "@centrava/sdk/api";
import { unwrap } from "./api-problem";

export interface Setup {
  /** An active vault, preferably one that already accepts an asset. */
  readonly destination: Destination | null;
  readonly customer: Customer | null;
  /** An active deposit address on that vault. */
  readonly address: DepositAddress | null;
}

export type SetupStep = "destination" | "customer" | "deposit";

const PAGE = "100";

export async function loadSetup(client: Client): Promise<Setup> {
  const destinations = (await unwrap(listDestinations({ client, query: { limit: PAGE } }))).data.filter(
    (d) => d.status === "active",
  );
  const destination = destinations.find((d) => d.allowed_assets.length > 0) ?? destinations[0] ?? null;
  if (destination !== null) {
    const addresses = await unwrap(
      listDepositAddresses({ client, query: { destination: destination.id, limit: PAGE } }),
    );
    const address = addresses.data.find((a) => a.status === "active");
    if (address) {
      const customer = await unwrap(getCustomer({ client, path: { id: address.customer } }));
      return { destination, customer, address };
    }
  }
  const customers = await unwrap(listCustomers({ client, query: { limit: PAGE } }));
  return { destination, customer: customers.data.find((c) => c.status === "active") ?? null, address: null };
}

/** The latest deposit to the address, or null while none has arrived. */
export async function loadFirstDeposit(client: Client, address: string): Promise<Deposit | null> {
  const page = await unwrap(listDeposits({ client, query: { deposit_address: address, limit: "1" } }));
  return page.data[0] ?? null;
}

/** The step to do now. A vault that accepts no asset would record no deposit, so it is not done. */
export function currentStep(setup: Setup): SetupStep {
  if (setup.destination === null || setup.destination.allowed_assets.length === 0) return "destination";
  return setup.address === null ? "customer" : "deposit";
}

/** Explains a wrong address before the API is asked; null when it looks like a contract address. */
export function vaultAddressProblem(value: string): string | null {
  if (/^C[A-Z2-7]{55}$/.test(value)) return null;
  if (value.startsWith("W"))
    return "This is a deposit address (W…). Enter the vault's own address, which starts with C.";
  if (value.startsWith("G") || value.startsWith("M")) {
    return "This is an account address. Enter the vault contract's address, which starts with C.";
  }
  if (value.startsWith("S"))
    return "This looks like a secret key. Never paste it anywhere. Enter the vault's C… address.";
  return "A vault address starts with C and has 56 characters.";
}
