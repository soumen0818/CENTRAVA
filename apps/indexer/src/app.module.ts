import { type DynamicModule, Module } from "@nestjs/common";
import { INDEXER_ENV, type IndexerEnv } from "./config/env.js";
import { HealthController } from "./health/health.controller.js";

@Module({})
export class AppModule {
  /** The validated environment is passed in, so tests can supply their own. */
  static register(env: IndexerEnv): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController],
      providers: [{ provide: INDEXER_ENV, useValue: env }],
    };
  }
}
