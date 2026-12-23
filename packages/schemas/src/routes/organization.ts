// The caller's organization and the asset catalogue of its environment's network (P5-T08).
import { z } from "zod";
import { publicId, timestamp } from "../contract/common.js";
import { defineRoute } from "../contract/route.js";

export const NETWORKS = ["stellar:local", "stellar:testnet", "stellar:mainnet"] as const;

const network = z.enum(NETWORKS).meta({
  description: "The Stellar network. `stellar:local` is a development network and belongs to the testnet environment.",
});

export const OrganizationSchema = z
  .object({
    id: publicId("org"),
    object: z.literal("organization"),
    name: z.string().meta({ examples: ["Acme Exchange"] }),
    slug: z.string().meta({ examples: ["acme-exchange"] }),
    environment: z.enum(["testnet", "mainnet"]).meta({ description: "The environment of this request." }),
    mainnet_enabled: z
      .boolean()
      .meta({ description: "Whether the organization may use mainnet. Always false while Centrava is testnet-only." }),
    require_two_factor: z
      .boolean()
      .meta({ description: "Whether members must turn on two-factor authentication to use the dashboard." }),
    created_at: timestamp,
  })
  .meta({ id: "Organization", description: "The organization the credentials belong to." });

export const AssetSchema = z
  .object({
    id: publicId("ast"),
    object: z.literal("asset"),
    network,
    kind: z.enum(["sac_native", "sac_classic", "sep41"]).meta({
      description:
        "`sac_native`: XLM. `sac_classic`: a classic Stellar asset (code + issuer). Both use their Stellar Asset Contract. `sep41`: another token contract (never verified, so never allow-listed).",
    }),
    code: z.string().meta({ examples: ["USDC"] }),
    issuer: z.string().nullable().meta({ description: "Issuing account (`G…`) of a classic asset; null for XLM." }),
    contract_id: z.string().meta({ description: "The token contract (`C…`) whose events are read." }),
    decimals: z
      .number()
      .int()
      .meta({
        description: "Amounts are whole raw units; divide by 10^decimals to display them.",
        examples: [7],
      }),
    symbol: z.string().meta({ examples: ["USDC"] }),
    name: z.string().meta({ examples: ["USD Coin"] }),
    verified: z.boolean().meta({
      description:
        "True when `contract_id` is the Stellar Asset Contract derived from the asset itself. Only verified assets can be allow-listed: a look-alike token can never create a deposit.",
    }),
  })
  .meta({ id: "Asset", description: "A token Centrava knows on one network." });

export const AssetListSchema = z
  .object({ object: z.literal("list"), data: z.array(AssetSchema) })
  .meta({ id: "AssetList", description: "Every asset of the network, by symbol." });

export const getOrganization = defineRoute({
  operationId: "getOrganization",
  method: "get",
  path: "/v1/organization",
  tag: "Organization",
  summary: "Get the organization",
  description: "The organization of the API key or signed-in member, and the environment of this request.",
  access: { permission: "org:read" },
  response: { status: 200, description: "The organization.", schema: OrganizationSchema },
});

export const updateOrganization = defineRoute({
  operationId: "updateOrganization",
  method: "patch",
  path: "/v1/organization",
  tag: "Organization",
  summary: "Change the organization's settings",
  description:
    "Dashboard session only. Changing `require_two_factor` needs a sign-in within the last 10 minutes, and you can require it only after turning on two-factor authentication yourself. Members without it are then refused until they turn it on. Audited.",
  access: { permission: "org:write" },
  request: {
    body: z
      .strictObject({
        name: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .optional()
          .meta({ examples: ["Acme Exchange"] }),
        require_two_factor: z.boolean().optional(),
      })
      .refine((body) => body.name !== undefined || body.require_two_factor !== undefined, {
        message: "send name, require_two_factor or both",
      }),
  },
  response: { status: 200, description: "The organization after the change.", schema: OrganizationSchema },
  errors: ["reauthentication_required", "two_factor_setup_required"],
});

export const listAssets = defineRoute({
  operationId: "listAssets",
  method: "get",
  path: "/v1/assets",
  tag: "Organization",
  summary: "List assets",
  description:
    "The asset catalogue of the network this environment uses (testnet: `stellar:testnet`, or `stellar:local` in development). The catalogue is the same for every organization and is changed only by Centrava's maintainers, so no API key can add a token.",
  access: { permission: "org:read" },
  response: { status: 200, description: "The catalogue.", schema: AssetListSchema },
  errors: ["environment_disabled"],
});
