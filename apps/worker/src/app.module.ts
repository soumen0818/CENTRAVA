import { createMetricsRegistry, httpLoggerOptions, logDestination } from "@centrava/observability";
import { type DynamicModule, Module } from "@nestjs/common";
import { LoggerModule } from "nestjs-pino";
import { WORKER_ENV, type WorkerEnv } from "./config/env.js";
import { HealthController } from "./health/health.controller.js";
import { HousekeepingModule } from "./housekeeping/housekeeping.module.js";
import { ShutdownRegistry } from "./lifecycle/shutdown-registry.js";
import { MetricsController } from "./metrics/metrics.controller.js";
import { METRICS_REGISTRY } from "./metrics/tokens.js";
import { ReconciliationModule } from "./reconciliation/reconciliation.module.js";
import { WebhooksModule } from "./webhooks/webhooks.module.js";

export interface AppModuleOptions {
  /** Run the webhook jobs (needs the database). Off in HTTP-only tests. */
  readonly webhooks?: boolean;
  /** Run the scheduled housekeeping jobs (pg-boss; needs the database). */
  readonly housekeeping?: boolean;
  /** Execute reconciliation runs (needs the database; reads balances from the RPC). */
  readonly reconciliation?: boolean;
}

@Module({})
export class AppModule {
  /** The validated environment is passed in, so tests can supply their own. */
  static register(env: WorkerEnv, options: AppModuleOptions = {}): DynamicModule {
    const registry = createMetricsRegistry("worker");
    return {
      module: AppModule,
      imports: [
        LoggerModule.forRoot({
          pinoHttp: [httpLoggerOptions({ service: "worker", level: env.LOG_LEVEL }), logDestination()],
        }),
        ...(options.webhooks === true ? [WebhooksModule.register(env, registry)] : []),
        ...(options.housekeeping === true ? [HousekeepingModule.register(env, registry)] : []),
        ...(options.reconciliation === true ? [ReconciliationModule.register(env, registry)] : []),
      ],
      controllers: [HealthController, MetricsController],
      providers: [
        { provide: WORKER_ENV, useValue: env },
        { provide: METRICS_REGISTRY, useValue: registry },
        ShutdownRegistry,
      ],
    };
  }
}
