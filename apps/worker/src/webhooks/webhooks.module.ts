// Webhook work in the worker (webhooks.md): the fan-out loop (P6-T04) turns events into deliveries,
// and the dispatch loop (P6-T05) sends them. Connects to the database as centrava_system, starts once
// the app is up, and on shutdown lets the current batch and the attempts in flight finish (each is
// recorded) before closing the connections.
import { createSecretBox } from "@centrava/core/webhooks";
import {
  createSystemDatabase,
  fanOutBacklog,
  fanOutPendingEvents,
  NotificationListener,
  type SystemDatabase,
  WEBHOOK_FANOUT_CHANNEL,
} from "@centrava/db";
import { type Registry, registerPoolMetrics } from "@centrava/observability";
import {
  type DynamicModule,
  Inject,
  Injectable,
  Logger,
  Module,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";
import type { WorkerEnv } from "../config/env.js";
import { DispatchLoop } from "./dispatch/dispatch-loop.js";
import { type AttemptReport, Dispatcher } from "./dispatch/dispatcher.js";
import { FanOutLoop } from "./fan-out/fan-out-loop.js";
import { type AttemptResult, WebhookMetrics } from "./webhook-metrics.js";

const SYSTEM_DATABASE = Symbol("SYSTEM_DATABASE");
const WEBHOOK_METRICS = Symbol("WEBHOOK_METRICS");
export const FAN_OUT_LOOP = Symbol("FAN_OUT_LOOP");
export const DISPATCH_LOOP = Symbol("DISPATCH_LOOP");

type WebhookDispatchLoop = DispatchLoop<Parameters<Dispatcher["attempt"]>[0], AttemptReport>;

/** Starts the fan-out after bootstrap and stops it (then the database pool) on shutdown. */
@Injectable()
class WebhooksLifecycle implements OnApplicationBootstrap, OnApplicationShutdown {
  constructor(
    @Inject(FAN_OUT_LOOP) private readonly fanOut: FanOutLoop,
    @Inject(DISPATCH_LOOP) private readonly dispatch: WebhookDispatchLoop,
    @Inject(SYSTEM_DATABASE) private readonly database: SystemDatabase,
  ) {}

  onApplicationBootstrap(): void {
    this.fanOut.start();
    this.dispatch.start();
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([this.fanOut.stop(), this.dispatch.stop()]);
    await this.database.close();
  }
}

function createFanOutLoop(
  env: WorkerEnv,
  database: SystemDatabase,
  metrics: WebhookMetrics,
  dispatch: WebhookDispatchLoop,
): FanOutLoop {
  const logger = new Logger("webhook-fanout");
  return new FanOutLoop({
    fanOut: () => fanOutPendingEvents(database),
    listen: (onNotify, onClosed) =>
      NotificationListener.connect({
        url: env.DATABASE_URL_SYSTEM,
        applicationName: "centrava-worker-fanout",
        channel: WEBHOOK_FANOUT_CHANNEL,
        onNotify,
        onClosed,
      }),
    onEvent: (event) => {
      switch (event.type) {
        case "batch":
          metrics.batch(event.events, event.deliveries);
          if (event.deliveries > 0) dispatch.notify(); // new deliveries are due now
          logger.debug({ msg: "events fanned out", events: event.events, deliveries: event.deliveries });
          break;
        case "error":
          metrics.failure();
          logger.error({ msg: "fan-out failed; retrying", err: event.error, delayMs: event.delayMs });
          break;
        case "listen_failed":
          logger.warn({ msg: "cannot listen for new events; polling only", err: event.error });
          break;
        case "listen_closed":
          logger.warn({ msg: "event listener closed; polling until it reconnects", reason: event.reason });
          break;
      }
    },
  });
}

function attemptResult(report: AttemptReport): AttemptResult {
  if (report.outcome.endpointGone) return "gone";
  return report.outcome.status === "failed_retrying" ? "retrying" : report.outcome.status;
}

function createDispatchLoop(env: WorkerEnv, database: SystemDatabase, metrics: WebhookMetrics): WebhookDispatchLoop {
  const logger = new Logger("webhook-dispatch");
  const dispatcher = new Dispatcher({
    database,
    secretBox: createSecretBox(env.WEBHOOK_SECRET_KEK),
    allowHttpOnTestnet: env.ALLOW_HTTP_WEBHOOKS,
  });
  return new DispatchLoop({
    claim: (limit) => dispatcher.claim(limit),
    attempt: (delivery) => dispatcher.attempt(delivery),
    onInFlight: (count) => metrics.inFlight(count),
    onEvent: (event) => {
      switch (event.type) {
        case "attempt": {
          const { report } = event;
          if (!report.recorded) {
            logger.warn({
              msg: "attempt already recorded by another worker; result dropped",
              delivery: report.delivery.id,
            });
            break;
          }
          const result = attemptResult(report);
          metrics.attempt(result, report.durationMs);
          // IDs, status and error code only: never the URL (it may hold tokens), secrets or bodies.
          const fields = {
            delivery: report.delivery.id,
            endpoint: report.delivery.endpoint.id,
            attempt: report.attemptNumber,
            result,
            responseStatus: report.outcome.responseStatus,
            errorCode: report.outcome.errorCode,
            durationMs: report.durationMs,
          };
          if (result === "succeeded" || result === "retrying") logger.debug({ msg: "webhook attempt", ...fields });
          else logger.warn({ msg: "webhook delivery ended without success", ...fields });
          break;
        }
        case "attempt_error":
          metrics.recordFailure();
          logger.error({
            msg: "could not record a webhook attempt; it will repeat when the lease expires",
            err: event.error,
          });
          break;
        case "claim_error":
          metrics.claimFailure();
          logger.error({ msg: "claiming due deliveries failed; retrying", err: event.error, delayMs: event.delayMs });
          break;
      }
    },
  });
}

@Module({})
export class WebhooksModule {
  static register(env: WorkerEnv, registry: Registry): DynamicModule {
    return {
      module: WebhooksModule,
      providers: [
        {
          provide: SYSTEM_DATABASE,
          useFactory: () => {
            const database = createSystemDatabase({
              url: env.DATABASE_URL_SYSTEM,
              applicationName: "centrava-worker",
              max: 10,
            });
            registerPoolMetrics(registry, { webhooks: () => database.poolStats() });
            return database;
          },
        },
        {
          provide: WEBHOOK_METRICS,
          inject: [SYSTEM_DATABASE],
          useFactory: (database: SystemDatabase) => new WebhookMetrics(registry, () => fanOutBacklog(database)),
        },
        {
          provide: DISPATCH_LOOP,
          inject: [SYSTEM_DATABASE, WEBHOOK_METRICS],
          useFactory: (database: SystemDatabase, metrics: WebhookMetrics) => createDispatchLoop(env, database, metrics),
        },
        {
          provide: FAN_OUT_LOOP,
          inject: [SYSTEM_DATABASE, WEBHOOK_METRICS, DISPATCH_LOOP],
          useFactory: (database: SystemDatabase, metrics: WebhookMetrics, dispatch: WebhookDispatchLoop) =>
            createFanOutLoop(env, database, metrics, dispatch),
        },
        WebhooksLifecycle,
      ],
      exports: [FAN_OUT_LOOP, DISPATCH_LOOP],
    };
  }
}
