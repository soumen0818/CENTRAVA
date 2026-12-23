import { createMetricsRegistry, httpLoggerOptions, logDestination } from "@centrava/observability";
import { type DynamicModule, Module } from "@nestjs/common";
import { APP_FILTER, APP_INTERCEPTOR } from "@nestjs/core";
import { LoggerModule } from "nestjs-pino";
import type { DestinationStream } from "pino";
import { ApiKeysController } from "./api-keys/api-keys.controller.js";
import { ApiKeysService } from "./api-keys/api-keys.service.js";
import { AuthModule } from "./auth/auth.module.js";
import { AUTH_BASE_PATH } from "./auth/better-auth.js";
import type { EmailSender } from "./auth/email/email-sender.js";
import type { PasswordBreachChecker } from "./auth/password-breach.js";
import { API_ENV, type ApiEnv } from "./config/env.js";
import { DatabaseModule } from "./database/database.module.js";
import { HealthController } from "./health/health.controller.js";
import { IdempotencyService } from "./http/idempotency.js";
import { ProblemDetailsFilter } from "./http/problem-details.filter.js";
import { RequestValidationInterceptor } from "./http/request-validation.interceptor.js";
import { ShutdownRegistry } from "./lifecycle/shutdown-registry.js";
import { METRICS_REGISTRY } from "./metrics/tokens.js";
import { ApiReferenceController } from "./reference/api-reference.controller.js";
import { WhoamiController } from "./whoami/whoami.controller.js";

@Module({})
export class AppModule {
  /** The validated environment is passed in, so tests can supply their own (and capture logs). */
  static register(
    env: ApiEnv,
    options: {
      logDestination?: DestinationStream | undefined;
      emailSender?: EmailSender | undefined;
      passwordBreachChecker?: PasswordBreachChecker | undefined;
    } = {},
  ): DynamicModule {
    return {
      module: AppModule,
      imports: [
        LoggerModule.forRoot({
          pinoHttp: [
            httpLoggerOptions({
              service: "api",
              level: env.LOG_LEVEL,
              // Password-reset links carry their token in the path.
              secretPathPrefixes: [`${AUTH_BASE_PATH}/reset-password/`],
            }),
            options.logDestination ?? logDestination(),
          ],
        }),
        DatabaseModule.register(env),
        AuthModule.register(env, {
          emailSender: options.emailSender,
          passwordBreachChecker: options.passwordBreachChecker,
        }),
      ],
      controllers: [HealthController, ApiReferenceController, WhoamiController, ApiKeysController],
      providers: [
        { provide: API_ENV, useValue: env },
        { provide: METRICS_REGISTRY, useFactory: () => createMetricsRegistry("api") },
        { provide: APP_FILTER, useClass: ProblemDetailsFilter },
        { provide: APP_INTERCEPTOR, useClass: RequestValidationInterceptor },
        ShutdownRegistry,
        IdempotencyService,
        ApiKeysService,
      ],
    };
  }
}
