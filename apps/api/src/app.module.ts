import { createSecretBox, type HostResolver, systemResolver } from "@centrava/core/webhooks";
import { createMetricsRegistry, httpLoggerOptions, logDestination } from "@centrava/observability";
import { type DynamicModule, Module } from "@nestjs/common";
import { APP_FILTER, APP_INTERCEPTOR } from "@nestjs/core";
import { LoggerModule } from "nestjs-pino";
import type { DestinationStream } from "pino";
import { ApiKeysController } from "./api-keys/api-keys.controller.js";
import { ApiKeysService } from "./api-keys/api-keys.service.js";
import { AuditLogsController } from "./audit/audit-logs.controller.js";
import { AuthModule } from "./auth/auth.module.js";
import { AUTH_BASE_PATH } from "./auth/better-auth.js";
import type { EmailSender } from "./auth/email/email-sender.js";
import type { PasswordBreachChecker } from "./auth/password-breach.js";
import { API_ENV, type ApiEnv } from "./config/env.js";
import { CustomersController } from "./customers/customers.controller.js";
import { CustomersService } from "./customers/customers.service.js";
import { DepositAddressesController } from "./customers/deposit-addresses.controller.js";
import { DepositAddressesService } from "./customers/deposit-addresses.service.js";
import { TestDepositsService } from "./customers/test-deposits.service.js";
import { FriendbotTestPayer, TEST_PAYER, type TestPayer } from "./customers/test-payer.js";
import { DatabaseModule } from "./database/database.module.js";
import { CHAIN_READER, type ChainReader, RpcChainReader } from "./destinations/chain-reader.js";
import { DestinationsController } from "./destinations/destinations.controller.js";
import { DestinationsService } from "./destinations/destinations.service.js";
import { OrganizationController } from "./destinations/organization.controller.js";
import { EventsController } from "./events/events.controller.js";
import { ExceptionsController } from "./exceptions/exceptions.controller.js";
import { ExceptionsService } from "./exceptions/exceptions.service.js";
import { HealthController } from "./health/health.controller.js";
import { IdempotencyService } from "./http/idempotency.js";
import { ProblemDetailsFilter } from "./http/problem-details.filter.js";
import { requestContext } from "./http/request-context.js";
import { RequestValidationInterceptor } from "./http/request-validation.interceptor.js";
import { IndexerStatusController } from "./indexer/indexer-status.controller.js";
import { LedgerController } from "./ledger/ledger.controller.js";
import { LedgerService } from "./ledger/ledger.service.js";
import { ShutdownRegistry } from "./lifecycle/shutdown-registry.js";
import { MembersController } from "./members/members.controller.js";
import { MembersService } from "./members/members.service.js";
import { METRICS_REGISTRY } from "./metrics/tokens.js";
import { MovementsController } from "./movements/movements.controller.js";
import { MovementsService } from "./movements/movements.service.js";
import { ReconciliationRunsController } from "./reconciliation/reconciliation-runs.controller.js";
import { ReconciliationRunsService } from "./reconciliation/reconciliation-runs.service.js";
import { ApiReferenceController } from "./reference/api-reference.controller.js";
import { WebhookDeliveriesController } from "./webhooks/webhook-deliveries.controller.js";
import { WebhookDeliveriesService } from "./webhooks/webhook-deliveries.service.js";
import { WebhookEndpointsController } from "./webhooks/webhook-endpoints.controller.js";
import {
  WEBHOOK_HOST_RESOLVER,
  WEBHOOK_SECRET_BOX,
  WebhookEndpointsService,
} from "./webhooks/webhook-endpoints.service.js";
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
      /** Tests pass a fake network; otherwise the configured Stellar RPC servers are used. */
      chainReader?: ChainReader | undefined;
      /** Tests pass a fake one; otherwise friendbot funds an account per payment. */
      testPayer?: TestPayer | undefined;
      /** Tests pass fixed DNS answers for webhook URLs; otherwise the system resolver is used. */
      webhookResolver?: HostResolver | undefined;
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
              context: requestContext,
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
      controllers: [
        HealthController,
        ApiReferenceController,
        WhoamiController,
        OrganizationController,
        DestinationsController,
        CustomersController,
        DepositAddressesController,
        MovementsController,
        LedgerController,
        ReconciliationRunsController,
        ExceptionsController,
        EventsController,
        WebhookEndpointsController,
        WebhookDeliveriesController,
        AuditLogsController,
        IndexerStatusController,
        MembersController,
        ApiKeysController,
      ],
      providers: [
        { provide: API_ENV, useValue: env },
        { provide: CHAIN_READER, useValue: options.chainReader ?? RpcChainReader.fromEnv(env) },
        { provide: TEST_PAYER, useValue: options.testPayer ?? FriendbotTestPayer.fromEnv(env) },
        { provide: WEBHOOK_SECRET_BOX, useFactory: () => createSecretBox(env.WEBHOOK_SECRET_KEK) },
        { provide: WEBHOOK_HOST_RESOLVER, useValue: options.webhookResolver ?? systemResolver },
        { provide: METRICS_REGISTRY, useFactory: () => createMetricsRegistry("api") },
        { provide: APP_FILTER, useClass: ProblemDetailsFilter },
        { provide: APP_INTERCEPTOR, useClass: RequestValidationInterceptor },
        ShutdownRegistry,
        IdempotencyService,
        ApiKeysService,
        DestinationsService,
        CustomersService,
        DepositAddressesService,
        TestDepositsService,
        MovementsService,
        LedgerService,
        ReconciliationRunsService,
        ExceptionsService,
        MembersService,
        WebhookEndpointsService,
        WebhookDeliveriesService,
      ],
    };
  }
}
