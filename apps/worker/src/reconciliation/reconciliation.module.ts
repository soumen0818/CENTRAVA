// Reconciliation in the worker (P8-T02): executes the runs that are waiting in the database.
// Its own small connection pool, so long comparisons never hold up webhook deliveries. An RPC that
// is away does not stop the worker from starting: the runs end as `failed` and say why.
import { createSystemDatabase, type SystemDatabase } from "@centrava/db";
import type { Registry } from "@centrava/observability";
import { createRpcBalanceReader, networkConfig, verifyNetwork } from "@centrava/stellar";
import {
  type DynamicModule,
  Inject,
  Injectable,
  Logger,
  Module,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";
import type { WorkerEnv } from "../config/env.js";
import { ReconciliationLoop } from "./reconciliation-loop.js";
import { ReconciliationMetrics } from "./reconciliation-metrics.js";
import { ReconciliationRunner, type RunReport } from "./reconciliation-runner.js";

const RECONCILIATION_LOOP = Symbol("RECONCILIATION_LOOP");
const RECONCILIATION_DATABASE = Symbol("RECONCILIATION_DATABASE");

@Injectable()
class ReconciliationLifecycle implements OnApplicationBootstrap, OnApplicationShutdown {
  constructor(
    @Inject(RECONCILIATION_LOOP) private readonly loop: ReconciliationLoop,
    @Inject(RECONCILIATION_DATABASE) private readonly database: SystemDatabase,
  ) {}

  onApplicationBootstrap(): void {
    this.loop.start();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.loop.stop();
    await this.database.close();
  }
}

/** IDs, counts and ledgers only: amounts are the tenant's business and are in the exception. */
function logRun(logger: Logger, report: RunReport): void {
  const { outcome, ...fields } = report;
  switch (outcome) {
    case "matched":
      logger.log({ msg: "reconciliation matched", ...fields });
      break;
    case "discrepancy":
      logger.warn({ msg: "reconciliation found a discrepancy; an exception is open", ...fields });
      break;
    case "incomplete":
    case "failed": {
      const { error, ...rest } = fields as typeof fields & { error?: unknown };
      logger.warn({ msg: `reconciliation ${outcome}: nothing was compared`, ...rest, err: error });
      break;
    }
    case "retrying": {
      const { error, ...rest } = fields as typeof fields & { error?: unknown };
      logger.error({ msg: "reconciliation run failed; it will be tried again", ...rest, err: error });
      break;
    }
    case "released":
      logger.log({ msg: "reconciliation run given back on shutdown", ...fields });
      break;
    case "lost":
      logger.warn({ msg: "another worker took over the reconciliation run", ...fields });
      break;
  }
}

function createLoop(env: WorkerEnv, database: SystemDatabase, registry: Registry): ReconciliationLoop {
  const logger = new Logger("reconciliation");
  const metrics = new ReconciliationMetrics(registry);
  const config = networkConfig({ network: env.STELLAR_NETWORK, rpcUrls: env.STELLAR_RPC_URLS });
  const runner = new ReconciliationRunner({
    database,
    network: `stellar:${env.STELLAR_NETWORK}`,
    reader: createRpcBalanceReader(config),
    verifyNetwork: () => verifyNetwork(config),
  });
  return new ReconciliationLoop({
    runNext: (signal) => runner.runNext(signal),
    onEvent: (event) => {
      if (event.type === "run") {
        metrics.run(event.report);
        logRun(logger, event.report);
      } else {
        metrics.error();
        logger.error({
          msg: "claiming a reconciliation run failed; retrying",
          err: event.error,
          delayMs: event.delayMs,
        });
      }
    },
  });
}

@Module({})
export class ReconciliationModule {
  static register(env: WorkerEnv, registry: Registry): DynamicModule {
    return {
      module: ReconciliationModule,
      providers: [
        {
          provide: RECONCILIATION_DATABASE,
          useFactory: () =>
            createSystemDatabase({
              url: env.DATABASE_URL_SYSTEM,
              applicationName: "centrava-worker-reconciliation",
              max: 4,
            }),
        },
        {
          provide: RECONCILIATION_LOOP,
          inject: [RECONCILIATION_DATABASE],
          useFactory: (database: SystemDatabase) => createLoop(env, database, registry),
        },
        ReconciliationLifecycle,
      ],
    };
  }
}
