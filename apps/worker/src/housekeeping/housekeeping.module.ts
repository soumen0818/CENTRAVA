// Housekeeping in the worker (P6-T07): starts the pg-boss job runner once the app is up and stops
// it (letting running jobs finish) on shutdown. Its own small database pool for the clean-ups;
// pg-boss keeps another for its queue.
import { createSystemDatabase, type SystemDatabase } from "@centrava/db";
import { Counter, METRIC_PREFIX, type Registry } from "@centrava/observability";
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
import { HOUSEKEEPING_JOBS, Housekeeping } from "./housekeeping-jobs.js";

const HOUSEKEEPING = Symbol("HOUSEKEEPING");
const HOUSEKEEPING_DATABASE = Symbol("HOUSEKEEPING_DATABASE");

@Injectable()
class HousekeepingLifecycle implements OnApplicationBootstrap, OnApplicationShutdown {
  constructor(
    @Inject(HOUSEKEEPING) private readonly housekeeping: Housekeeping,
    @Inject(HOUSEKEEPING_DATABASE) private readonly database: SystemDatabase,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.housekeeping.start();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.housekeeping.stop();
    await this.database.close();
  }
}

function createHousekeeping(env: WorkerEnv, database: SystemDatabase, registry: Registry): Housekeeping {
  const logger = new Logger("housekeeping");
  const runs = new Counter({
    name: `${METRIC_PREFIX}housekeeping_runs_total`,
    help: "Housekeeping job runs, by job and result (failed runs are retried).",
    // Not `job`: Prometheus keeps that name for itself and would rename ours.
    labelNames: ["job_name", "result"],
    registers: [registry],
  });
  const changed = new Counter({
    name: `${METRIC_PREFIX}housekeeping_rows_total`,
    help: "Rows changed by housekeeping jobs (deleted, cleared or disabled), by job.",
    labelNames: ["job_name"],
    registers: [registry],
  });
  // Counters start at 0, so that increase() sees the first failure too.
  for (const { name } of HOUSEKEEPING_JOBS) {
    for (const result of ["completed", "failed"]) runs.inc({ job_name: name, result }, 0);
  }
  return new Housekeeping({
    connectionString: env.DATABASE_URL_SYSTEM,
    database,
    onEvent: (event) => {
      switch (event.type) {
        case "completed":
          runs.inc({ job_name: event.job, result: "completed" });
          changed.inc({ job_name: event.job }, event.changed);
          logger.log({
            msg: "housekeeping job done",
            job: event.job,
            changed: event.changed,
            durationMs: event.durationMs,
          });
          break;
        case "failed":
          runs.inc({ job_name: event.job, result: "failed" });
          logger.error({ msg: "housekeeping job failed; it will be retried", job: event.job, err: event.error });
          break;
        case "error":
          logger.error({ msg: "job runner error", err: event.error });
          break;
      }
    },
  });
}

@Module({})
export class HousekeepingModule {
  static register(env: WorkerEnv, registry: Registry): DynamicModule {
    return {
      module: HousekeepingModule,
      providers: [
        {
          provide: HOUSEKEEPING_DATABASE,
          useFactory: () =>
            createSystemDatabase({
              url: env.DATABASE_URL_SYSTEM,
              applicationName: "centrava-worker-housekeeping",
              max: 2,
            }),
        },
        {
          provide: HOUSEKEEPING,
          inject: [HOUSEKEEPING_DATABASE],
          useFactory: (database: SystemDatabase) => createHousekeeping(env, database, registry),
        },
        HousekeepingLifecycle,
      ],
    };
  }
}
