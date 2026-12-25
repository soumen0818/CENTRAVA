// Deposit addresses (P5-T09): what a customer pays to. On a vault destination it is a muxed
// contract address (`W…`, CAP-84) that carries the customer's random routing ID, so every payment
// to it is attributed to that customer.
import { z } from "zod";
import { AssetRefSchema, listOf, paginationQuery, publicId, rawAmount, timestamp } from "../contract/common.js";
import { defineRoute } from "../contract/route.js";
import { NETWORKS } from "./organization.js";

export const ROUTING_STRATEGIES = ["stellar.muxed_contract", "stellar.muxed_account", "stellar.memo_id"] as const;

const strategy = z.enum(ROUTING_STRATEGIES).meta({
  description:
    "How the customer is encoded. MVP: `stellar.muxed_contract` (a `W…` address on a vault). `stellar.muxed_account` and `stellar.memo_id` arrive in Beta.",
});

export const DepositAddressSchema = z
  .object({
    id: publicId("addr"),
    object: z.literal("deposit_address"),
    environment: z.enum(["testnet", "mainnet"]),
    customer: publicId("cus"),
    destination: publicId("dst"),
    network: z.enum(NETWORKS),
    strategy,
    address: z.string().meta({
      description: "What the customer sends to.",
      examples: ["WDDXHMBWA3UTOQ7M4DTTN56HQU2VOMX65JOKYW7QLA5NHUM4PZEMGQ2SZKQKBNDPJPCJS"],
    }),
    memo: z
      .object({ type: z.literal("id"), value: z.string() })
      .nullable()
      .meta({ description: "The memo the payment must carry (memo strategy only); null otherwise." }),
    routing_id: z
      .string()
      .regex(/^[1-9][0-9]{0,18}$/)
      .meta({
        description: "The random 63-bit number that identifies the customer, as a string (never a JSON number).",
        examples: ["8371926450012345678"],
      }),
    status: z.enum(["active", "disabled"]).meta({
      description:
        "`disabled`: payments to it are still recorded but go to suspense with an exception instead of the customer's balance.",
    }),
    instructions: z
      .object({
        summary: z.string(),
        supports_classic_payments: z.boolean().meta({
          description: "Whether a classic Stellar payment operation can reach this address (false for `W…`).",
        }),
      })
      .meta({ description: "What to tell the payer." }),
    created_at: timestamp,
    disabled_at: timestamp.nullable(),
  })
  .meta({ id: "DepositAddress", description: "An address one customer pays to." });

export const DepositAddressListSchema = listOf(DepositAddressSchema, "DepositAddressList");

export const createDepositAddress = defineRoute({
  operationId: "createDepositAddress",
  method: "post",
  path: "/v1/deposit-addresses",
  tag: "Deposit addresses",
  summary: "Get or create a deposit address",
  description:
    "Returns the customer's active address on the destination for the strategy, creating it with a fresh random routing ID if there is none (`201`; an existing one is `200`). The customer and the destination must be active. Add assets to the destination's allow-list, or payments create no deposits.",
  access: { permission: "deposit_addresses:write" },
  request: {
    body: z.strictObject({
      customer: publicId("cus"),
      destination: publicId("dst"),
      strategy: strategy.optional().meta({ description: "Default: the MVP strategy for the destination's kind." }),
    }),
  },
  response: {
    status: 201,
    description: "A new address.",
    schema: DepositAddressSchema,
    existing: { status: 200, description: "The customer's existing active address." },
  },
  errors: [
    "resource_not_found",
    "customer_archived",
    "destination_paused",
    "destination_archived",
    "routing_strategy_unsupported",
  ],
  idempotency: "required",
});

export const listDepositAddresses = defineRoute({
  operationId: "listDepositAddresses",
  method: "get",
  path: "/v1/deposit-addresses",
  tag: "Deposit addresses",
  summary: "List deposit addresses",
  description: "Newest first, disabled ones included.",
  access: { permission: "deposit_addresses:read" },
  request: {
    query: z.strictObject({
      ...paginationQuery("addr"),
      customer: publicId("cus").optional().meta({ description: "Only this customer's addresses." }),
      destination: publicId("dst").optional().meta({ description: "Only addresses on this destination." }),
      address: z
        .string()
        .regex(/^(G[A-Z2-7]{55}|[MW][A-Z2-7]{68})$/)
        .optional()
        .meta({
          description:
            "Only this exact address (`W…`, `M…`, or the shared `G…` of memo addresses, which matches every address on that account).",
          examples: ["WAQDCGGFPA4ZBV2YRWXGM7LQMZNPAVWEPTQHHDDUHSKYGBKF2LBJLDXQAAAAAAAAAAAAA"],
        }),
    }),
  },
  response: { status: 200, description: "A page of deposit addresses.", schema: DepositAddressListSchema },
});

export const getDepositAddress = defineRoute({
  operationId: "getDepositAddress",
  method: "get",
  path: "/v1/deposit-addresses/{id}",
  tag: "Deposit addresses",
  summary: "Get a deposit address",
  access: { permission: "deposit_addresses:read" },
  request: { params: z.strictObject({ id: publicId("addr") }) },
  response: { status: 200, description: "The deposit address.", schema: DepositAddressSchema },
  errors: ["resource_not_found"],
});

export const disableDepositAddress = defineRoute({
  operationId: "disableDepositAddress",
  method: "post",
  path: "/v1/deposit-addresses/{id}/disable",
  tag: "Deposit addresses",
  summary: "Disable a deposit address",
  description:
    "Final. Later payments to it are recorded but go to suspense with an exception, never to the customer. Its routing ID is never given out again. Disabling a disabled address changes nothing and returns it. The next `POST /v1/deposit-addresses` for the customer creates a new address.",
  access: { permission: "deposit_addresses:write" },
  request: { params: z.strictObject({ id: publicId("addr") }) },
  response: { status: 200, description: "The disabled address.", schema: DepositAddressSchema },
  errors: ["resource_not_found"],
});

export const TestDepositSchema = z
  .object({
    object: z.literal("test_deposit"),
    deposit_address: publicId("addr"),
    network: z.enum(NETWORKS),
    asset: AssetRefSchema,
    amount: rawAmount.meta({ description: "What was paid: always 1 XLM, in raw units." }),
    payer: z.string().meta({ description: "The account made for this one payment (`G…`)." }),
    transaction_hash: z.string().regex(/^[0-9a-f]{64}$/),
    ledger: z.number().int().nullable().meta({
      description: "The ledger that confirmed it. Null: sent, but not confirmed when this was answered.",
    }),
  })
  .meta({ id: "TestDeposit", description: "A play-money payment Centrava made to one of your addresses." });

export const sendTestDeposit = defineRoute({
  operationId: "sendTestDeposit",
  method: "post",
  path: "/v1/deposit-addresses/{id}/test-deposit",
  tag: "Deposit addresses",
  summary: "Send a test deposit",
  description:
    "Testnet only. Makes a new account, funds it with free test XLM from friendbot, and pays 1 XLM from it to the address: a real payment on the test network, found and booked like any other. The answer comes when the network has confirmed it, usually within 15 seconds; the deposit follows a few seconds later. Each call sends another payment, one at a time per organization (`429 rate_limited`). The address's destination must accept XLM (`422 asset_not_allowed`). `503 service_unavailable` means that friendbot or the network did not do it.",
  access: { permission: "deposit_addresses:write" },
  request: { params: z.strictObject({ id: publicId("addr") }) },
  response: { status: 201, description: "The payment was sent.", schema: TestDepositSchema },
  errors: ["resource_not_found", "environment_disabled", "asset_not_allowed", "service_unavailable"],
  idempotency: { unsupported: "every call sends one more play-money payment" },
});
