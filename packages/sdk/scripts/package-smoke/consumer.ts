// Type-checked, never run (scripts/check-package.sh): the published types are complete and strict.
import { Centrava, ConflictError, type Customer, type Deposit, parseAmount } from "@centrava/sdk";
import { verifyWebhook } from "@centrava/sdk/webhooks";

const centrava = new Centrava({ apiKey: "ck_test_example", baseUrl: "http://localhost:4000" });

export async function customerFor(ref: string): Promise<Customer> {
  try {
    return await centrava.customers.create({ external_ref: ref });
  } catch (error) {
    if (!(error instanceof ConflictError) || error.code !== "external_ref_taken") throw error;
    const page = await centrava.customers.list({ external_ref: ref });
    return page.data[0] as Customer;
  }
}

export async function deposits(customer: string): Promise<Deposit[]> {
  const found: Deposit[] = [];
  for await (const deposit of centrava.deposits.list({ customer, limit: 100, created: { gte: new Date(0) } })) {
    found.push(deposit);
  }
  return found;
}

export function credited(payload: string, headers: Record<string, string>): bigint | null {
  const event = verifyWebhook({ payload, headers, secret: "whsec_…" });
  return event.type === "deposit.credited" ? BigInt(event.data.object.amount) : null;
}

export const raw: string = parseAmount("12.5", 7);

// @ts-expect-error money is never a number
parseAmount(12.5, 7);
// @ts-expect-error a typo in a filter does not compile
centrava.deposits.list({ costumer: "cus_1" });
// @ts-expect-error a status that does not exist
centrava.deposits.list({ status: "paid" });
