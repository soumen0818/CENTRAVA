// `pnpm db:resume-stream`: sets a halted (gap, error) or paused stream back to running after an
// operator dealt with the cause (indexer-and-processing §7). Audited (`indexer.stream_resumed`).
// Platform operators only: whoever can reach the database with the indexer role, naming themselves.
//
//   pnpm db:resume-stream --network testnet --group 0 \
//     --requested-by <operator user uuid> --actor ops@example.com --reason "RPC retention restored" [--epoch <n>]
import { parseArgs } from "node:util";
import type { Uuid } from "@centrava/core";
import { loadEnvOrExit, postgresUrl } from "@centrava/core/env";
import { z } from "zod";
import { resumeStream } from "../indexer/resume.js";
import { currentNetworkEpoch, type NetworkId } from "../indexer/streams.js";
import { createSystemDatabase } from "../tenant.js";

const env = loadEnvOrExit("db:resume-stream", z.object({ DATABASE_URL_SYSTEM: postgresUrl() }));

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const args = z
  .object({
    network: z.enum(["local", "testnet", "mainnet"]),
    group: z.coerce.number().int().min(0),
    "requested-by": z.string().regex(UUID, "must be a lower-case UUID"),
    actor: z.string().trim().min(1).max(255),
    reason: z.string().trim().min(1),
    epoch: z.coerce.number().int().min(1).optional(),
  })
  .safeParse(
    parseArgs({
      options: {
        network: { type: "string" },
        group: { type: "string" },
        "requested-by": { type: "string" },
        actor: { type: "string" },
        reason: { type: "string" },
        epoch: { type: "string" },
      },
      strict: true,
    }).values,
  );
if (!args.success) {
  const problems = args.error.issues.map((issue) => `  --${issue.path.join(".")}: ${issue.message}`).join("\n");
  process.stderr.write(`db:resume-stream: invalid options\n${problems}\n`);
  process.exit(2);
}

const network = `stellar:${args.data.network}` as NetworkId;
const database = createSystemDatabase({ url: env.DATABASE_URL_SYSTEM, applicationName: "centrava-db-resume", max: 1 });
try {
  const networkEpoch = args.data.epoch ?? (await database.systemTx((tx) => currentNetworkEpoch(tx, network)));
  const result = await resumeStream(database, {
    network,
    networkEpoch,
    destinationGroup: args.data.group,
    requestedBy: args.data["requested-by"] as Uuid,
    actorLabel: args.data.actor,
    reason: args.data.reason,
  });
  process.stdout.write(
    `db:resume-stream: stream ${args.data.group} on ${network} epoch ${networkEpoch} was ${result.previousStatus} and is running again from ledger ${result.cursorLedger ?? "(start)"}; the indexer picks it up within seconds\n`,
  );
} catch (error) {
  process.stderr.write(`db:resume-stream: failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
} finally {
  await database.close();
}
