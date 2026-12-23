// `pnpm db:replay`: asks the indexer to process a ledger range again (indexer-and-processing.md §5).
// Records an audited replay request; the network's processor carries it out within seconds.
// Platform operators only: until the API endpoint (P5) exists, whoever can reach the database with
// the indexer role can request one, and must name themselves.
//
//   pnpm db:replay --network testnet --from 1200 --to 1300 \
//     --requested-by <operator user uuid> --actor ops@example.com --reason "decoder fix #123" \
//     [--destination <destination uuid>] [--epoch <n>]
import { parseArgs } from "node:util";
import type { Uuid } from "@centrava/core";
import { loadEnvOrExit, postgresUrl } from "@centrava/core/env";
import { z } from "zod";
import { currentNetworkEpoch, type NetworkId } from "../indexer/streams.js";
import { requestReplay } from "../processor/replay.js";
import { createSystemDatabase } from "../tenant.js";

const env = loadEnvOrExit("db:replay", z.object({ DATABASE_URL_SYSTEM: postgresUrl() }));

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const args = z
  .object({
    network: z.enum(["local", "testnet", "mainnet"]),
    from: z.coerce.number().int().min(1),
    to: z.coerce.number().int().min(1),
    "requested-by": z.string().regex(UUID, "must be a lower-case UUID"),
    actor: z.string().trim().min(1).max(255),
    reason: z.string().trim().min(1),
    destination: z.string().regex(UUID, "must be a lower-case UUID").optional(),
    epoch: z.coerce.number().int().min(1).optional(),
  })
  .safeParse(
    parseArgs({
      options: {
        network: { type: "string" },
        from: { type: "string" },
        to: { type: "string" },
        "requested-by": { type: "string" },
        actor: { type: "string" },
        reason: { type: "string" },
        destination: { type: "string" },
        epoch: { type: "string" },
      },
      strict: true,
    }).values,
  );
if (!args.success) {
  const problems = args.error.issues.map((issue) => `  --${issue.path.join(".")}: ${issue.message}`).join("\n");
  process.stderr.write(`db:replay: invalid options\n${problems}\n`);
  process.exit(2);
}

const network = `stellar:${args.data.network}` as NetworkId;
const database = createSystemDatabase({ url: env.DATABASE_URL_SYSTEM, applicationName: "centrava-db-replay", max: 1 });
try {
  const networkEpoch = args.data.epoch ?? (await database.systemTx((tx) => currentNetworkEpoch(tx, network)));
  const id = await requestReplay(database, {
    network,
    networkEpoch,
    ledgerFrom: args.data.from,
    ledgerTo: args.data.to,
    ...(args.data.destination === undefined ? {} : { destinationId: args.data.destination }),
    requestedBy: args.data["requested-by"] as Uuid,
    actorLabel: args.data.actor,
    reason: args.data.reason,
  });
  process.stdout.write(
    `db:replay: requested ${id} (${network} epoch ${networkEpoch}, ledgers ${args.data.from}–${args.data.to}); the processor carries it out within seconds\n`,
  );
} catch (error) {
  process.stderr.write(`db:replay: failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
} finally {
  await database.close();
}
