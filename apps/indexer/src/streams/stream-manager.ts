// The indexer's stream manager (plan P4-T01): makes sure the network's stream exists, then runs a
// StreamSupervisor that leases streams and runs the ingest worker on each one it holds. Several
// indexer instances can run against the same database: each stream is ingested by exactly one,
// and a standby takes over within about one poll interval when the owner dies.
import {
  type AssignResult,
  assignDestinations,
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
import { safeErrorMessage } from "@centrava/observability";

/** The stream rows of one network, as the manager needs them. */
export interface StreamStore {
  currentEpoch(): Promise<number>;
  ensureStream(epoch: number, destinationGroup: number): Promise<StreamRow>;
  liveStreams(epoch: number): Promise<readonly StreamRow[]>;
  /** Gives every destination without a watch a slot on a stream (plan P4-T04). */
  assignDestinations(epoch: number): Promise<AssignResult>;
}

/** The real store: the @centrava/db stream helpers, each in its own system transaction. */
export function databaseStreamStore(database: SystemDatabase, network: NetworkId): StreamStore {
  return {
    currentEpoch: () => database.systemTx((tx) => currentNetworkEpoch(tx, network)),
    ensureStream: (networkEpoch, destinationGroup) =>
      database.systemTx((tx) => ensureLiveStream(tx, { network, networkEpoch, destinationGroup })),
    liveStreams: (epoch) => database.systemTx((tx) => loadLiveStreams(tx, network, epoch)),
    assignDestinations: (epoch) => assignDestinations(database, network, epoch),
  };
}

export interface StreamManagerLog {
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
}

export interface SupervisorHandle {
  start(): void;
  /** Looks for streams to take now, instead of waiting for the next poll. */
  tick(): Promise<void>;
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
  /** How often new destinations are assigned to streams. Default 5 s (watched within 10 s, P4-T04). */
  readonly assignIntervalMs?: number;
}

export class StreamManager {
  readonly #deps: StreamManagerDeps;
  #supervisor: SupervisorHandle | undefined;
  #assignTimer: NodeJS.Timeout | undefined;
  #assigning: Promise<void> | undefined;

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
    // Assign before the first lease, so streams start with their watch set.
    await this.#assign(epoch);
    this.#supervisor.start();
    this.#assignTimer = setInterval(() => void this.#assign(epoch), this.#deps.assignIntervalMs ?? 5_000);
    this.#assignTimer.unref();
  }

  /** One assignment pass; never two at once, and a failure is logged, not thrown. */
  #assign(epoch: number): Promise<void> {
    this.#assigning ??= (async () => {
      try {
        const result = await this.#deps.streams.assignDestinations(epoch);
        if (result.assigned.length > 0) {
          this.#deps.log.info("destinations assigned to streams", {
            count: result.assigned.length,
            groups: [...new Set(result.assigned.map((a) => a.destinationGroup))],
          });
        }
        // A new stream group: lease it now rather than at the next supervisor poll.
        if (result.createdStream) await this.#supervisor?.tick();
      } catch (error) {
        this.#deps.log.error("could not assign destinations", { error: safeErrorMessage(error) });
      } finally {
        this.#assigning = undefined;
      }
    })();
    return this.#assigning;
  }

  /** Stops every worker and releases every lease, so a standby can take over at once. */
  async stop(): Promise<void> {
    clearInterval(this.#assignTimer);
    await this.#assigning;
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
        log.error("stream worker failed; retrying later", {
          streamId: event.streamId,
          error: safeErrorMessage(event.error),
        });
        break;
      case "tick_failed":
        log.error("could not check streams", { error: safeErrorMessage(event.error) });
        break;
    }
  }
}
