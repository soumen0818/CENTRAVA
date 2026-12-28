// Destinations and their asset allow-lists (P5-T08, PRD FR-DST). A destination is an on-chain
// address the organization receives deposits on: in the MVP, a vault contract (`C…`).
import { z } from "zod";
import { listOf, paginationQuery, publicId, timestamp } from "../contract/common.js";
import { defineRoute } from "../contract/route.js";
import { NETWORKS } from "./organization.js";

const status = z.enum(["active", "allocation_paused", "archived"]).meta({
  description:
    "`active`: new deposit addresses can be issued. `allocation_paused`: no new deposit addresses, existing ones keep working. `archived`: final, nothing can be changed. Payments are recorded in every status, so money is never missed.",
});

/**
 * Destinations an environment may have. Archived ones count: they are still watched, because money
 * sent to them must not be missed, and each one costs the indexer a share of its requests.
 */
export const MAX_DESTINATIONS = 25;

export const DestinationSchema = z
  .object({
    id: publicId("dst"),
    object: z.literal("destination"),
    environment: z.enum(["testnet", "mainnet"]),
    network: z.enum(NETWORKS),
    kind: z
      .enum(["vault_contract", "stellar_account"])
      .meta({ description: "`vault_contract` (`C…`). `stellar_account` (`G…`) arrives in Beta." }),
    address: z.string().meta({ examples: ["CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"] }),
    label: z.string().meta({ examples: ["Main USDC vault"] }),
    status,
    watch_from_ledger: z
      .number()
      .int()
      .nullable()
      .meta({
        description:
          "The first ledger whose payments count: the network's latest ledger when the destination was registered. Payments in earlier ledgers are not recorded.",
        examples: [1843210],
      }),
    allowed_assets: z
      .array(
        z.object({
          id: publicId("ast"),
          symbol: z.string().meta({ examples: ["USDC"] }),
          contract_id: z.string(),
          decimals: z.number().int(),
        }),
      )
      .meta({ description: "Only these tokens create deposits on this destination (fake-token defence)." }),
    created_at: timestamp,
  })
  .meta({ id: "Destination", description: "An on-chain address the organization receives deposits on." });

export const DestinationListSchema = listOf(DestinationSchema, "DestinationList");

const destinationParams = z.strictObject({ id: publicId("dst") });

export const createDestination = defineRoute({
  operationId: "createDestination",
  method: "post",
  path: "/v1/destinations",
  tag: "Destinations",
  summary: "Register a destination",
  description: `Registers a vault contract of this environment's network. Centrava first checks on the network that the contract exists and is not a token contract, and records the network's latest ledger as \`watch_from_ledger\`: payments from that ledger on are recorded. Add assets to the allow-list next (\`PUT /v1/destinations/{id}/assets/{asset}\`); until then, no payment creates a deposit. Registering does not prove you control the address (Beta), and each address can belong to one organization only. An environment has at most ${MAX_DESTINATIONS} destinations, archived ones included.`,
  access: { permission: "destinations:write" },
  request: {
    body: z.strictObject({
      address: z
        .string()
        .regex(/^C[A-Z2-7]{55}$/, { message: "must be a contract address (C…)" })
        .meta({
          description: "The vault contract (`C…`). Not a muxed `W…` address: those are deposit addresses.",
          examples: ["CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"],
        }),
      label: z
        .string()
        .trim()
        .min(1)
        .max(100)
        .meta({ description: "A name to tell destinations apart.", examples: ["Main USDC vault"] }),
    }),
  },
  response: { status: 201, description: "The new destination.", schema: DestinationSchema },
  errors: [
    "destination_already_registered",
    "destination_limit_reached",
    "destination_not_found_on_chain",
    "destination_unsupported",
    "environment_disabled",
    "service_unavailable",
  ],
});

export const listDestinations = defineRoute({
  operationId: "listDestinations",
  method: "get",
  path: "/v1/destinations",
  tag: "Destinations",
  summary: "List destinations",
  description: "Every destination of the organization in this environment, archived ones included.",
  access: { permission: "destinations:read" },
  request: { query: z.strictObject(paginationQuery("dst")) },
  response: { status: 200, description: "A page of destinations.", schema: DestinationListSchema },
});

export const getDestination = defineRoute({
  operationId: "getDestination",
  method: "get",
  path: "/v1/destinations/{id}",
  tag: "Destinations",
  summary: "Get a destination",
  access: { permission: "destinations:read" },
  request: { params: destinationParams },
  response: { status: 200, description: "The destination.", schema: DestinationSchema },
  errors: ["resource_not_found"],
});

export const updateDestination = defineRoute({
  operationId: "updateDestination",
  method: "patch",
  path: "/v1/destinations/{id}",
  tag: "Destinations",
  summary: "Update a destination",
  description:
    "Changes the label or the status. Archiving is final. The address and network never change: register a new destination instead.",
  access: { permission: "destinations:write" },
  request: {
    params: destinationParams,
    body: z
      .strictObject({
        label: z.string().trim().min(1).max(100).optional(),
        status: status.optional(),
      })
      .refine((body) => body.label !== undefined || body.status !== undefined, {
        message: "send label, status or both",
      }),
  },
  response: { status: 200, description: "The destination after the change.", schema: DestinationSchema },
  errors: ["resource_not_found", "destination_archived"],
});

const allowListParams = z.strictObject({ id: publicId("dst"), asset: publicId("ast") });

export const allowDestinationAsset = defineRoute({
  operationId: "allowDestinationAsset",
  method: "put",
  path: "/v1/destinations/{id}/assets/{asset}",
  tag: "Destinations",
  summary: "Allow an asset",
  description:
    "Adds a verified asset of the destination's network to its allow-list. Payments of that token create deposits from now on (earlier payments are not booked again). Adding an asset that is already allowed changes nothing.",
  access: { permission: "destinations:write" },
  request: { params: allowListParams },
  response: { status: 200, description: "The destination with its allow-list.", schema: DestinationSchema },
  errors: ["resource_not_found", "asset_not_allowed", "destination_archived"],
});

export const disallowDestinationAsset = defineRoute({
  operationId: "disallowDestinationAsset",
  method: "delete",
  path: "/v1/destinations/{id}/assets/{asset}",
  tag: "Destinations",
  summary: "Remove an asset",
  description:
    "Removes an asset from the allow-list: later payments of that token no longer create deposits: each is reported as an `unsupported_asset` exception instead (money leaving the destination in that token is still recorded). Who added it stays on record. Removing an asset that is not allowed changes nothing.",
  access: { permission: "destinations:write" },
  request: { params: allowListParams },
  response: { status: 200, description: "The destination with its allow-list.", schema: DestinationSchema },
  errors: ["resource_not_found", "destination_archived"],
});
