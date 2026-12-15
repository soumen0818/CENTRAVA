import { type DynamicModule, Module } from "@nestjs/common";
import { API_ENV, type ApiEnv } from "./config/env.js";
import { HealthController } from "./health/health.controller.js";

@Module({})
export class AppModule {
  /** The validated environment is passed in, so tests can supply their own. */
  static register(env: ApiEnv): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController],
      providers: [{ provide: API_ENV, useValue: env }],
    };
  }
}
