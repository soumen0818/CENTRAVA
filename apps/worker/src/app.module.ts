import { type DynamicModule, Module } from "@nestjs/common";
import { WORKER_ENV, type WorkerEnv } from "./config/env.js";
import { HealthController } from "./health/health.controller.js";

@Module({})
export class AppModule {
  /** The validated environment is passed in, so tests can supply their own. */
  static register(env: WorkerEnv): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController],
      providers: [{ provide: WORKER_ENV, useValue: env }],
    };
  }
}
