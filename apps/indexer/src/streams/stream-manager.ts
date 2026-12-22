// The indexer's stream manager (plan P4-T01): makes sure the network's stream exists, then runs a
// StreamSupervisor that leases streams and runs the ingest worker on each one it holds. Several
// indexer instances can run against the same database: each stream is ingested by exactly one,
// and a standby takes over within about one poll interval when the owner dies.
import {
  currentNetworkEpoch,
  ensureLiveStream,
  loadLiveStreams,
  type NetworkId,
  type StreamRow,
  type StreamSupervisorOptions,
  type StreamWorker,
  type SupervisorEvent,
  type SystemDatabase,
} from "@centrava/db";

/** The stream rows of one network, as the manager needs them. */
export interface StreamStore {
  currentEpoch(): Promise<number>;
  ensureStream(epoch: number, destinationGroup: number): Promise<StreamRow>;
  liveStreams(epoch: number): Promise<readonly StreamRow[]>;
}

/** The real store: the @centrava/db stream helpers, each in its own system transaction. */
export function databaseStreamStore(database: SystemDatabase, network: NetworkId): StreamStore {
  return {
    currentEpoch: () => database.systemTx((tx) => currentNetworkEpoch(tx, network)),
    ensureStream: (networkEpoch, destinationGroup) =>
      database.systemTx((tx) => ensureLiveStream(tx, { network, networkEpoch, destinationGroup })),
    liveStreams: (epoch) => database.systemTx((tx) => loadLiveStreams(tx, network, epoch)),
  };
}

export interface StreamManagerLog {
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
}

export interface SupervisorHandle {
  start(): void;
  stop(): Promise<void>;
  readonly heldStreamIds: readonly string[];
}

export interface StreamManagerDeps {
  readonly network: NetworkId;
  /** URL of the indexer role (centrava_system), for the lease connections. */
  readonly databaseUrl: string;
  readonly streams: StreamStore;
  readonly createSupervisor: (options: StreamSupervisorOptions) => SupervisorHandle;
  readonly worker: StreamWorker;
  readonly log: StreamManagerLog;
  readonly pollIntervalMs?: number;
  readonly renewIntervalMs?: number;
}

export class StreamManager {
  readonly #deps: StreamManagerDeps;
  #supervisor: SupervisorHandle | undefined;

  constructor(deps: StreamManagerDeps) {
    this.#deps = deps;
  }

  get heldStreamIds(): readonly string[] {
    return this.#supervisor?.heldStreamIds ?? [];
  }

  /** Ensures the network's first stream exists and starts leasing. Throws if the database is unreachable. */
  async start(): Promise<void> {
    const { network, streams, log } = this.#deps;
    const epoch = await streams.currentEpoch();
    // Group 0 always exists, so a fresh deployment starts reading. More groups come with more
    // destinations (five per RPC request, plan P4-T04).
    const first = await streams.ensureStream(epoch, 0);
    log.info("stream manager starting", { network, epoch, firstStream: first.id });
    this.#supervisor = this.#deps.createSupervisor({
      listStreams: () => streams.liveStreams(epoch),
      worker: this.#deps.worker,
      lease: {
        url: this.#deps.databaseUrl,
        applicationName: "centrava-indexer-lease",
        ...(this.#deps.renewIntervalMs === undefined ? {} : { renewIntervalMs: this.#deps.renewIntervalMs }),
      },
      ...(this.#deps.pollIntervalMs === undefined ? {} : { pollIntervalMs: this.#deps.pollIntervalMs }),
      onEvent: (event) => this.#logEvent(event),
    });
    this.#supervisor.start();
  }

  /** Stops every worker and releases every lease, so a standby can take over at once. */
  async stop(): Promise<void> {
    await this.#supervisor?.stop();
    this.#supervisor = undefined;
    this.#deps.log.info("stream manager stopped");
  }

  #logEvent(event: SupervisorEvent): void {
    const { log } = this.#deps;
    switch (event.type) {
      case "acquired":
        log.info("stream leased", { streamId: event.streamId });
        break;
      case "released":
        log.info("stream released", { streamId: event.streamId });
        break;
      case "lost":
        log.warn("stream lease lost; worker stopped", { streamId: event.streamId, reason: event.reason });
        break;
      case "worker_failed":
        log.error("stream worker failed; retrying later", { streamId: event.streamId, error: describe(event.error) });
        break;
      case "tick_failed":
        log.error("could not check streams", { error: describe(event.error) });
        break;
    }
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Until ingestion lands (plan P4-T02), a leased stream is only held: nothing is read or written.
 * Holding it already proves the lease and takeover behaviour in a running deployment.
 */
export const holdWorker: StreamWorker = (_stream, signal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
