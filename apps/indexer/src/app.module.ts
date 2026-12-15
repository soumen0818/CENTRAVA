import { createMetricsRegistry, httpLoggerOptions } from "@centrava/observability";
import { type DynamicModule, Module } from "@nestjs/common";
import { LoggerModule } from "nestjs-pino";
import { INDEXER_ENV, type IndexerEnv } from "./config/env.js";
import { HealthController } from "./health/health.controller.js";
import { ShutdownRegistry } from "./lifecycle/shutdown-registry.js";
import { MetricsController } from "./metrics/metrics.controller.js";
import { METRICS_REGISTRY } from "./metrics/tokens.js";

@Module({})
export class AppModule {
  /** The validated environment is passed in, so tests can supply their own. */
  static register(env: IndexerEnv): DynamicModule {
    return {
      module: AppModule,
      imports: [LoggerModule.forRoot({ pinoHttp: httpLoggerOptions({ service: "indexer", level: env.LOG_LEVEL }) })],
      controllers: [HealthController, MetricsController],
      providers: [
        { provide: INDEXER_ENV, useValue: env },
        { provide: METRICS_REGISTRY, useFactory: () => createMetricsRegistry("indexer") },
        ShutdownRegistry,
      ],
    };
  }
}
