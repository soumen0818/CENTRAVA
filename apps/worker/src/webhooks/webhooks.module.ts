// Webhook work in the worker (webhooks.md): the fan-out loop (P6-T04) now; the dispatcher (P6-T05)
// joins it. Connects to the database as centrava_system, starts once the app is up, and on shutdown
// lets the current batch finish before closing the connections.
import {
  createSystemDatabase,
  fanOutBacklog,
  fanOutPendingEvents,
  NotificationListener,
  type SystemDatabase,
  WEBHOOK_FANOUT_CHANNEL,
} from "@centrava/db";
import type { Registry } from "@centrava/observability";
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
import { FanOutLoop } from "./fan-out/fan-out-loop.js";
import { WebhookMetrics } from "./webhook-metrics.js";

const SYSTEM_DATABASE = Symbol("SYSTEM_DATABASE");
export const FAN_OUT_LOOP = Symbol("FAN_OUT_LOOP");

/** Starts the fan-out after bootstrap and stops it (then the database pool) on shutdown. */
@Injectable()
class WebhooksLifecycle implements OnApplicationBootstrap, OnApplicationShutdown {
  constructor(
    @Inject(FAN_OUT_LOOP) private readonly fanOut: FanOutLoop,
    @Inject(SYSTEM_DATABASE) private readonly database: SystemDatabase,
  ) {}

  onApplicationBootstrap(): void {
    this.fanOut.start();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.fanOut.stop();
    await this.database.close();
  }
}

function createFanOutLoop(env: WorkerEnv, database: SystemDatabase, metrics: WebhookMetrics): FanOutLoop {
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

@Module({})
export class WebhooksModule {
  static register(env: WorkerEnv, registry: Registry): DynamicModule {
    return {
      module: WebhooksModule,
      providers: [
        {
          provide: SYSTEM_DATABASE,
          useFactory: () =>
            createSystemDatabase({ url: env.DATABASE_URL_SYSTEM, applicationName: "centrava-worker", max: 5 }),
        },
        {
          provide: FAN_OUT_LOOP,
          inject: [SYSTEM_DATABASE],
          useFactory: (database: SystemDatabase) =>
            createFanOutLoop(env, database, new WebhookMetrics(registry, () => fanOutBacklog(database))),
        },
        WebhooksLifecycle,
      ],
      exports: [FAN_OUT_LOOP],
    };
  }
}
