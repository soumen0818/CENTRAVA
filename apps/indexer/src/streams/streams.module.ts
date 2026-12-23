import {
  applyCatchUp,
  createSystemDatabase,
  haltStream,
  latestStoredEvent,
  loadStreamWatches,
  readStreamPosition,
  StreamSupervisor,
  type SystemDatabase,
  storePage,
} from "@centrava/db";
import { createRpcEventSource, type NetworkConfig, networkConfig, verifyNetwork } from "@centrava/stellar";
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
import { createIngestWorker } from "../ingest/ingest-worker.js";
import { databaseStreamStore, StreamManager } from "./stream-manager.js";

export const STREAM_MANAGER = Symbol("STREAM_MANAGER");
const SYSTEM_DATABASE = Symbol("SYSTEM_DATABASE");
const NETWORK_CONFIG = Symbol("NETWORK_CONFIG");

/** Starts the stream manager once the app is up, and stops it (releasing leases) on shutdown. */
@Injectable()
class StreamLifecycle implements OnApplicationBootstrap, OnApplicationShutdown {
  constructor(
    @Inject(STREAM_MANAGER) private readonly manager: StreamManager,
    @Inject(SYSTEM_DATABASE) private readonly database: SystemDatabase,
    @Inject(NETWORK_CONFIG) private readonly network: NetworkConfig,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    // Refuse to start against an RPC on another network or an old protocol (stellar-integration §2).
    const { unreachable } = await verifyNetwork(this.network);
    if (unreachable.length > 0) new Logger("streams").warn({ msg: "fallback RPC not answering", unreachable });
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
          provide: NETWORK_CONFIG,
          useFactory: () => networkConfig({ network: env.STELLAR_NETWORK, rpcUrls: env.STELLAR_RPC_URLS }),
        },
        {
          provide: SYSTEM_DATABASE,
          useFactory: () => createSystemDatabase({ url: env.DATABASE_URL_SYSTEM, applicationName: "centrava-indexer" }),
        },
        {
          provide: STREAM_MANAGER,
          inject: [SYSTEM_DATABASE, NETWORK_CONFIG],
          useFactory: (database: SystemDatabase, config: NetworkConfig) => {
            const logger = new Logger("streams");
            const network = `stellar:${env.STELLAR_NETWORK}` as const;
            return new StreamManager({
              network,
              databaseUrl: env.DATABASE_URL_SYSTEM,
              streams: databaseStreamStore(database, network),
              createSupervisor: (options) => new StreamSupervisor(options),
              worker: createIngestWorker({
                source: createRpcEventSource(config),
                store: {
                  position: (streamId) => readStreamPosition(database, streamId),
                  storePage: (stream, expected, page) => storePage(database, stream, expected, page),
                  watches: (stream) => loadStreamWatches(database, stream.id),
                  applyCatchUp: (stream, expected, to, watchIds) =>
                    applyCatchUp(database, stream, expected, to, watchIds),
                  halt: (stream, expected, request) => haltStream(database, stream, expected, request),
                  latestEvent: (stream) => latestStoredEvent(database, stream),
                },
                onHalt: (report) =>
                  logger.error({ msg: "stream halted: an operator must act (never skipped)", ...report }),
                onPage: (report) => {
                  if (report.inserted > 0 || !report.caughtUp) logger.log({ msg: "page stored", ...report });
                },
              }),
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
