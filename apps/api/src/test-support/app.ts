import "reflect-metadata";
import type { HostResolver } from "@centrava/core/webhooks";
import type { Type } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import { Logger } from "nestjs-pino";
import type { DestinationStream } from "pino";
import { AppModule } from "../app.module.js";
import type { EmailSender } from "../auth/email/email-sender.js";
import type { PasswordBreachChecker } from "../auth/password-breach.js";
import { APP_OPTIONS, configureApp } from "../bootstrap.js";
import type { ApiEnv } from "../config/env.js";
import type { TestPayer } from "../customers/test-payer.js";
import type { ChainReader } from "../destinations/chain-reader.js";
import { testApiEnv } from "./env.js";

/** The real application (same module and HTTP setup as main.ts), optionally with test controllers. */
export async function createTestApp(
  options: {
    env?: ApiEnv;
    controllers?: Type[];
    logDestination?: DestinationStream;
    emailSender?: EmailSender;
    passwordBreachChecker?: PasswordBreachChecker;
    chainReader?: ChainReader;
    testPayer?: TestPayer;
    webhookResolver?: HostResolver;
  } = {},
): Promise<NestExpressApplication> {
  const env = options.env ?? testApiEnv();
  const moduleRef = await Test.createTestingModule({
    imports: [
      AppModule.register(env, {
        logDestination: options.logDestination,
        emailSender: options.emailSender,
        passwordBreachChecker: options.passwordBreachChecker,
        chainReader: options.chainReader,
        testPayer: options.testPayer,
        webhookResolver: options.webhookResolver,
      }),
    ],
    controllers: options.controllers ?? [],
  }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>(APP_OPTIONS);
  // As in main.ts, for tests that read the log.
  if (options.logDestination !== undefined) app.useLogger(app.get(Logger));
  configureApp(app, { trustProxy: env.TRUST_PROXY });
  await app.init();
  return app;
}
