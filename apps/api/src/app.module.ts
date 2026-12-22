import { createMetricsRegistry, httpLoggerOptions, logDestination } from "@centrava/observability";
import { type DynamicModule, Module } from "@nestjs/common";
import { LoggerModule } from "nestjs-pino";
import { API_ENV, type ApiEnv } from "./config/env.js";
import { HealthController } from "./health/health.controller.js";
import { ShutdownRegistry } from "./lifecycle/shutdown-registry.js";
import { METRICS_REGISTRY } from "./metrics/tokens.js";

@Module({})
export class AppModule {
  /** The validated environment is passed in, so tests can supply their own. */
  static register(env: ApiEnv): DynamicModule {
    return {
      module: AppModule,
      imports: [
        LoggerModule.forRoot({
          pinoHttp: [httpLoggerOptions({ service: "api", level: env.LOG_LEVEL }), logDestination()],
        }),
      ],
      controllers: [HealthController],
      providers: [
        { provide: API_ENV, useValue: env },
        { provide: METRICS_REGISTRY, useFactory: () => createMetricsRegistry("api") },
        ShutdownRegistry,
      ],
    };
  }
}
