import { createMetricsRegistry, httpLoggerOptions, logDestination } from "@centrava/observability";
import { type DynamicModule, Module } from "@nestjs/common";
import { LoggerModule } from "nestjs-pino";
import { INDEXER_ENV, type IndexerEnv } from "./config/env.js";
import { HealthController } from "./health/health.controller.js";
import { ShutdownRegistry } from "./lifecycle/shutdown-registry.js";
import { MetricsController } from "./metrics/metrics.controller.js";
import { METRICS_REGISTRY } from "./metrics/tokens.js";
import { StreamsModule } from "./streams/streams.module.js";

export interface AppModuleOptions {
  /** Lease and run the network's streams (needs the database). Off in HTTP-only tests. */
  readonly streams?: boolean;
}

@Module({})
export class AppModule {
  /** The validated environment is passed in, so tests can supply their own. */
  static register(env: IndexerEnv, options: AppModuleOptions = {}): DynamicModule {
    const registry = createMetricsRegistry("indexer");
    return {
      module: AppModule,
      imports: [
        LoggerModule.forRoot({
          pinoHttp: [httpLoggerOptions({ service: "indexer", level: env.LOG_LEVEL }), logDestination()],
        }),
        ...(options.streams === true ? [StreamsModule.register(env, registry)] : []),
      ],
      controllers: [HealthController, MetricsController],
      providers: [
        { provide: INDEXER_ENV, useValue: env },
        { provide: METRICS_REGISTRY, useValue: registry },
        ShutdownRegistry,
      ],
    };
  }
}
