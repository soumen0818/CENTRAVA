// Indexer status (P5-T11): how far Centrava has read the network this environment uses. Platform
// health, the same for every organization on the network; it shows nothing about other tenants.
import { z } from "zod";
import { timestamp } from "../contract/common.js";
import { defineRoute } from "../contract/route.js";
import { NETWORKS } from "./organization.js";

/** Ledgers behind the network before the status says `behind` (≈ 5 minutes, as the indexer's alert). */
export const INDEXER_MAX_LAG_LEDGERS = 60;

export const IndexerStatusSchema = z
  .object({
    object: z.literal("indexer_status"),
    network: z.enum(NETWORKS),
    status: z.enum(["ok", "behind", "halted", "paused", "idle", "unknown"]).meta({
      description: `\`ok\`: reading, at most ${INDEXER_MAX_LAG_LEDGERS} ledgers behind. \`behind\`: more than that; deposits show up late but none are lost. \`halted\`: reading stopped for safety (see \`halt_reason\`); an operator must act. \`paused\`: stopped by an operator. \`idle\`: no destination is watched yet. \`unknown\`: the network or the indexer's position could not be read just now.`,
    }),
    halt_reason: z.enum(["gap", "reset", "error"]).nullable().meta({
      description:
        "Why reading halted: `gap` (events the RPC no longer keeps would be skipped), `reset` (the network was reset), `error`.",
    }),
    latest_ledger: z
      .number()
      .int()
      .nullable()
      .meta({ description: "The network's latest ledger; null if no RPC answered." }),
    processed_ledger: z
      .number()
      .int()
      .nullable()
      .meta({ description: "Every event up to this ledger has been stored (the slowest watched stream)." }),
    lag_ledgers: z
      .number()
      .int()
      .nullable()
      .meta({ description: "`latest_ledger − processed_ledger`; one ledger is about 5 seconds." }),
    pending_events: z
      .number()
      .int()
      .meta({ description: "Stored events waiting to be processed into deposits and outflows." }),
    updated_at: timestamp.nullable().meta({ description: "When the indexer last moved or changed status." }),
  })
  .meta({ id: "IndexerStatus", description: "How far Centrava has read the network." });

export const getIndexerStatus = defineRoute({
  operationId: "getIndexerStatus",
  method: "get",
  path: "/v1/indexer/status",
  tag: "Indexer",
  summary: "Get the indexer status",
  description:
    "For the network this environment uses. Deposits appear once their ledger is processed, so a `behind` or `halted` status explains a payment that has not shown up yet.",
  access: { permission: "indexer:read" },
  response: { status: 200, description: "The indexer status.", schema: IndexerStatusSchema },
  errors: ["environment_disabled"],
});
