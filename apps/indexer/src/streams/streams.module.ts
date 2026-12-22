import { createSystemDatabase, StreamSupervisor, type SystemDatabase } from "@centrava/db";
import {
  type DynamicModule,
  Inject,
  Injectable,
  Logger,
  Module,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { INDEXER_ENV, type IndexerEnv } from "../config/env.js";
import { databaseStreamStore, holdWorker, StreamManager } from "./stream-manager.js";

export const STREAM_MANAGER = Symbol("STREAM_MANAGER");
const SYSTEM_DATABASE = Symbol("SYSTEM_DATABASE");

/** Starts the stream manager once the app is up, and stops it (releasing leases) on shutdown. */
@Injectable()
class StreamLifecycle implements OnApplicationBootstrap, OnApplicationShutdown {
  constructor(
    @Inject(STREAM_MANAGER) private readonly manager: StreamManager,
    @Inject(SYSTEM_DATABASE) private readonly database: SystemDatabase,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.manager.start();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.manager.stop();
    await this.database.close();
  }
}

@Module({})
export class StreamsModule {
  static register(env: IndexerEnv): DynamicModule {
    return {
      module: StreamsModule,
      providers: [
        { provide: INDEXER_ENV, useValue: env },
        {
          provide: SYSTEM_DATABASE,
          useFactory: () => createSystemDatabase({ url: env.DATABASE_URL_SYSTEM, applicationName: "centrava-indexer" }),
        },
        {
          provide: STREAM_MANAGER,
          inject: [SYSTEM_DATABASE],
          useFactory: (database: SystemDatabase) => {
            const logger = new Logger("streams");
            const network = `stellar:${env.STELLAR_NETWORK}` as const;
            return new StreamManager({
              network,
              databaseUrl: env.DATABASE_URL_SYSTEM,
              streams: databaseStreamStore(database, network),
              createSupervisor: (options) => new StreamSupervisor(options),
              worker: holdWorker,
              log: {
                info: (message, context) => logger.log({ msg: message, ...context }),
                warn: (message, context) => logger.warn({ msg: message, ...context }),
                error: (message, context) => logger.error({ msg: message, ...context }),
              },
            });
          },
        },
        StreamLifecycle,
      ],
      exports: [STREAM_MANAGER],
    };
  }
}
