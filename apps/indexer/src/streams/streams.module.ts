import {
  applyCatchUp,
  createSystemDatabase,
  haltStream,
  latestStoredEvent,
  loadStreamWatches,
  readIndexerSnapshot,
  readStreamPosition,
  StreamSupervisor,
  type SystemDatabase,
  storePage,
} from "@centrava/db";
import type { Registry } from "@centrava/observability";
import {
  type ChainSource,
  createRpcEventSource,
  type NetworkConfig,
  networkConfig,
  verifyNetwork,
} from "@centrava/stellar";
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
import { READINESS } from "../health/readiness.js";
import { createIngestWorker } from "../ingest/ingest-worker.js";
import { IndexerMetrics } from "../metrics/indexer-metrics.js";
import { IndexerMonitor } from "../metrics/indexer-monitor.js";
import { instrumentChainSource } from "../metrics/instrument-chain-source.js";
import { createDatabaseProcessor } from "../processor/database-processor.js";
import type { ProcessorEvent, ProcessorLoop } from "../processor/processor-loop.js";
import { databaseStreamStore, StreamManager } from "./stream-manager.js";

export const STREAM_MANAGER = Symbol("STREAM_MANAGER");
export const PROCESSOR = Symbol("PROCESSOR");
const SYSTEM_DATABASE = Symbol("SYSTEM_DATABASE");
const NETWORK_CONFIG = Symbol("NETWORK_CONFIG");
const INDEXER_METRICS = Symbol("INDEXER_METRICS");
const CHAIN_SOURCE = Symbol("CHAIN_SOURCE");
const MONITOR = Symbol("MONITOR");

/**
 * Starts the stream manager (Stage 1) and the processor (Stage 2) once the app is up, and stops
 * both (releasing their leases) on shutdown.
 */
@Injectable()
class StreamLifecycle implements OnApplicationBootstrap, OnApplicationShutdown {
  constructor(
    @Inject(STREAM_MANAGER) private readonly manager: StreamManager,
    @Inject(PROCESSOR) private readonly processor: ProcessorLoop,
    @Inject(SYSTEM_DATABASE) private readonly database: SystemDatabase,
    @Inject(NETWORK_CONFIG) private readonly network: NetworkConfig,
    @Inject(MONITOR) private readonly monitor: IndexerMonitor,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    // Refuse to start against an RPC on another network or an old protocol (stellar-integration §2).
    const { unreachable } = await verifyNetwork(this.network);
    if (unreachable.length > 0) new Logger("streams").warn({ msg: "fallback RPC not answering", unreachable });
    await this.manager.start();
    this.processor.start();
    this.monitor.start();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.monitor.stop();
    await this.processor.stop();
    await this.manager.stop();
    await this.database.close();
  }
}

@Module({})
export class StreamsModule {
  static register(env: IndexerEnv, registry: Registry): DynamicModule {
    const network = `stellar:${env.STELLAR_NETWORK}` as const;
    return {
      module: StreamsModule,
      providers: [
        { provide: INDEXER_ENV, useValue: env },
        {
          provide: NETWORK_CONFIG,
          useFactory: () => networkConfig({ network: env.STELLAR_NETWORK, rpcUrls: env.STELLAR_RPC_URLS }),
        },
        { provide: INDEXER_METRICS, useValue: new IndexerMetrics(registry, network) },
        {
          provide: CHAIN_SOURCE,
          inject: [NETWORK_CONFIG, INDEXER_METRICS],
          useFactory: (config: NetworkConfig, metrics: IndexerMetrics) =>
            instrumentChainSource(createRpcEventSource(config), (method, seconds, outcome) =>
              metrics.observeRpc(method, seconds, outcome),
            ),
        },
        {
          provide: SYSTEM_DATABASE,
          useFactory: () => createSystemDatabase({ url: env.DATABASE_URL_SYSTEM, applicationName: "centrava-indexer" }),
        },
        {
          provide: STREAM_MANAGER,
          inject: [SYSTEM_DATABASE, CHAIN_SOURCE],
          useFactory: (database: SystemDatabase, source: ChainSource) => {
            const logger = new Logger("streams");
            return new StreamManager({
              network,
              databaseUrl: env.DATABASE_URL_SYSTEM,
              streams: databaseStreamStore(database, network),
              createSupervisor: (options) => new StreamSupervisor(options),
              worker: createIngestWorker({
                source,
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
        {
          provide: PROCESSOR,
          inject: [SYSTEM_DATABASE, INDEXER_METRICS],
          useFactory: (database: SystemDatabase, metrics: IndexerMetrics) => {
            const logger = new Logger("processor");
            return createDatabaseProcessor({
              database,
              network,
              databaseUrl: env.DATABASE_URL_SYSTEM,
              onEvent: (event) => {
                if (event.type === "batch") metrics.recordBatch(event.result);
                if (event.type === "retry") metrics.recordRetry();
                logProcessorEvent(logger, event);
              },
              onReplay: (run) => logger.log({ msg: "replay carried out: events queued again", ...run }),
            });
          },
        },
        {
          provide: MONITOR,
          inject: [SYSTEM_DATABASE, CHAIN_SOURCE, STREAM_MANAGER, PROCESSOR, INDEXER_METRICS],
          useFactory: (
            database: SystemDatabase,
            source: ChainSource,
            manager: StreamManager,
            processor: ProcessorLoop,
            metrics: IndexerMetrics,
          ) => {
            const logger = new Logger("monitor");
            metrics.trackLeases(() => ({ streams: manager.heldStreamIds.length, processor: processor.held }));
            return new IndexerMonitor({
              snapshot: () => readIndexerSnapshot(database, network),
              chainHealth: () => source.health(),
              heldStreamIds: () => manager.heldStreamIds,
              processorHeld: () => processor.held,
              metrics,
              onProblem: (part, error) =>
                error === null
                  ? logger.log({ msg: `${part} reachable again` })
                  : logger.warn({ msg: `${part} unreachable: not ready`, err: error }),
            });
          },
        },
        { provide: READINESS, useExisting: MONITOR },
        StreamLifecycle,
      ],
      exports: [STREAM_MANAGER, PROCESSOR, READINESS],
    };
  }
}

function logProcessorEvent(logger: Logger, event: ProcessorEvent): void {
  switch (event.type) {
    case "acquired":
      logger.log({ msg: "processor lease acquired: processing this network" });
      return;
    case "released":
      logger.log({ msg: "processor lease released" });
      return;
    case "lost":
      logger.warn({ msg: "processor lease lost", reason: event.reason });
      return;
    case "batch":
      logger.log({ msg: "events processed", ...event.result });
      return;
    case "retry":
      logger.warn({ msg: "event failed; retrying after a delay", ...event });
      return;
    case "error":
      logger.error({ msg: "processor error; retrying after a delay", delayMs: event.delayMs, err: event.error });
      return;
    case "listen_failed":
      logger.warn({ msg: "cannot listen for new events; polling only", err: event.error });
      return;
    case "listen_closed":
      logger.warn({ msg: "event listener closed; polling until it reconnects", reason: event.reason });
      return;
  }
}
