// Customers (P5-T09): the business's own users, identified by the business's `external_ref`.
// Keep personal data out: Centrava needs no names or emails to attribute deposits.
import { z } from "zod";
import { listOf, paginationQuery, publicId, timestamp } from "../contract/common.js";
import { defineRoute } from "../contract/route.js";

export const MAX_METADATA_KEYS = 50;
export const MAX_METADATA_BYTES = 8192;

const externalRef = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[\x21-\x7E](?:[\x20-\x7E]*[\x21-\x7E])?$/, {
    message: "must be printable ASCII without leading or trailing spaces",
  })
  .meta({ description: "Your own ID for this customer (unique per environment).", examples: ["user_8842"] });

const displayName = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .nullable()
  .meta({ description: "Optional label for the dashboard. Avoid personal data.", examples: ["Gold account 8842"] });

/** Up to 50 string values, 8 KB in all. Never store secrets or personal data here. */
const metadata = z
  .record(
    z.string().regex(/^[A-Za-z0-9_.-]{1,40}$/, { message: "keys are 1–40 letters, digits, _ . -" }),
    z.string().max(500),
  )
  .refine((value) => Object.keys(value).length <= MAX_METADATA_KEYS, {
    message: `at most ${MAX_METADATA_KEYS} keys`,
  })
  .refine((value) => new TextEncoder().encode(JSON.stringify(value)).length <= MAX_METADATA_BYTES, {
    message: `at most ${MAX_METADATA_BYTES} bytes`,
  })
  .meta({
    description: `Your own key-value pairs (strings; at most ${MAX_METADATA_KEYS} keys, ${MAX_METADATA_BYTES} bytes). No secrets or personal data.`,
    examples: [{ tier: "gold" }],
  });

const status = z.enum(["active", "archived"]).meta({
  description: "`archived`: gets no new deposit addresses; existing addresses keep working.",
});

export const CustomerSchema = z
  .object({
    id: publicId("cus"),
    object: z.literal("customer"),
    environment: z.enum(["testnet", "mainnet"]),
    external_ref: z.string().meta({ examples: ["user_8842"] }),
    display_name: z.string().nullable(),
    metadata: z.record(z.string(), z.string()),
    status,
    created_at: timestamp,
    updated_at: timestamp,
  })
  .meta({ id: "Customer", description: "One of your users, who receives deposit addresses." });

export const CustomerListSchema = listOf(CustomerSchema, "CustomerList");

const customerParams = z.strictObject({ id: publicId("cus") });

export const createCustomer = defineRoute({
  operationId: "createCustomer",
  method: "post",
  path: "/v1/customers",
  tag: "Customers",
  summary: "Create a customer",
  access: { permission: "customers:write" },
  request: {
    body: z.strictObject({
      external_ref: externalRef,
      display_name: displayName.optional(),
      metadata: metadata.optional(),
    }),
  },
  response: { status: 201, description: "The new customer.", schema: CustomerSchema },
  errors: ["external_ref_taken"],
});

export const listCustomers = defineRoute({
  operationId: "listCustomers",
  method: "get",
  path: "/v1/customers",
  tag: "Customers",
  summary: "List customers",
  description: "Newest first. Pass `external_ref` to find the customer with your own ID.",
  access: { permission: "customers:read" },
  request: {
    query: z.strictObject({
      ...paginationQuery("cus"),
      external_ref: externalRef.optional().meta({ description: "Only the customer with this `external_ref`." }),
    }),
  },
  response: { status: 200, description: "A page of customers.", schema: CustomerListSchema },
});

export const getCustomer = defineRoute({
  operationId: "getCustomer",
  method: "get",
  path: "/v1/customers/{id}",
  tag: "Customers",
  summary: "Get a customer",
  access: { permission: "customers:read" },
  request: { params: customerParams },
  response: { status: 200, description: "The customer.", schema: CustomerSchema },
  errors: ["resource_not_found"],
});

export const updateCustomer = defineRoute({
  operationId: "updateCustomer",
  method: "patch",
  path: "/v1/customers/{id}",
  tag: "Customers",
  summary: "Update a customer",
  description:
    "Changes the display name, the metadata (replaced as a whole) or the status. `external_ref` never changes.",
  access: { permission: "customers:write" },
  request: {
    params: customerParams,
    body: z
      .strictObject({ display_name: displayName.optional(), metadata: metadata.optional(), status: status.optional() })
      .refine((body) => Object.values(body).some((value) => value !== undefined), {
        message: "send display_name, metadata, status or a combination",
      }),
  },
  response: { status: 200, description: "The customer after the change.", schema: CustomerSchema },
  errors: ["resource_not_found"],
});
