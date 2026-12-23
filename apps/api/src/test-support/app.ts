import "reflect-metadata";
import type { Type } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { DestinationStream } from "pino";
import { AppModule } from "../app.module.js";
import { APP_OPTIONS, configureApp } from "../bootstrap.js";
import type { ApiEnv } from "../config/env.js";
import { testApiEnv } from "./env.js";

/** The real application (same module and HTTP setup as main.ts), optionally with test controllers. */
export async function createTestApp(
  options: { env?: ApiEnv; controllers?: Type[]; logDestination?: DestinationStream } = {},
): Promise<NestExpressApplication> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule.register(options.env ?? testApiEnv(), { logDestination: options.logDestination })],
    controllers: options.controllers ?? [],
  }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>(APP_OPTIONS);
  configureApp(app);
  await app.init();
  return app;
}
