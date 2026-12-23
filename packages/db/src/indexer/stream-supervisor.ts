// Stream supervisor (plan P4-T01): every indexer instance runs one. On each tick it lists the
// network's live streams and tries to lease every running one it does not hold yet; for each lease
// it runs the worker (ingest, P4-T02) until the lease is lost, the worker stops, or the supervisor
// stops. Two instances on the same database therefore split the streams, each stream with exactly
// one owner, and a standby takes over a stream within about one tick after its owner dies.
import { StreamLease, type StreamLeaseOptions } from "./stream-lease.js";
import type { StreamRow } from "./streams.js";

/** Runs one stream until `signal` aborts. Must stop promptly when it does. */
export type StreamWorker = (stream: StreamRow, signal: AbortSignal) => Promise<void>;

export type SupervisorEvent =
  | { readonly type: "acquired"; readonly streamId: string }
  | { readonly type: "lost"; readonly streamId: string; readonly reason: string }
  | { readonly type: "released"; readonly streamId: string }
  | { readonly type: "worker_failed"; readonly streamId: string; readonly error: unknown }
  | { readonly type: "tick_failed"; readonly error: unknown };

export interface StreamSupervisorOptions {
  /** The streams this instance may run (usually loadLiveStreams for the configured network). */
  readonly listStreams: () => Promise<readonly StreamRow[]>;
  readonly worker: StreamWorker;
  readonly lease: Omit<StreamLeaseOptions, "onLost">;
  /** How often to look for streams to take. Default 10 s. */
  readonly pollIntervalMs?: number;
  /** After a worker fails, wait this long before this instance tries the stream again. Default 30 s. */
  readonly retryAfterFailureMs?: number;
  readonly onEvent?: (event: SupervisorEvent) => void;
  /** Injected in tests. */
  readonly now?: () => number;
}

interface Running {
  readonly lease: StreamLease;
  readonly controller: AbortController;
  readonly done: Promise<void>;
}

export class StreamSupervisor {
  readonly #options: StreamSupervisorOptions;
  readonly #running = new Map<string, Running>();
  readonly #coolDown = new Map<string, number>();
  #timer: NodeJS.Timeout | undefined;
  #ticking: Promise<void> | undefined;
  #stopped = false;

  constructor(options: StreamSupervisorOptions) {
    this.#options = options;
  }

  /** Streams this instance currently runs. */
  get heldStreamIds(): readonly string[] {
    return [...this.#running.keys()];
  }

  /** Starts ticking (the first tick runs at once). */
  start(): void {
    if (this.#timer !== undefined || this.#stopped) return;
    void this.tick();
    this.#timer = setInterval(() => void this.tick(), this.#options.pollIntervalMs ?? 10_000);
    this.#timer.unref();
  }

  /** One pass: take free running streams, give up halted ones. Never runs twice at once. */
  tick(): Promise<void> {
    if (this.#ticking === undefined) {
      this.#ticking = this.#tick().finally(() => {
        this.#ticking = undefined;
      });
    }
    return this.#ticking;
  }

  async #tick(): Promise<void> {
    if (this.#stopped) return;
    let streams: readonly StreamRow[];
    try {
      streams = await this.#options.listStreams();
    } catch (error) {
      this.#emit({ type: "tick_failed", error });
      return;
    }
    const now = (this.#options.now ?? Date.now)();
    for (const stream of streams) {
      if (this.#stopped) return;
      const running = this.#running.get(stream.id);
      if (stream.status !== "running") {
        // Halted streams wait for an operator; never ingest them.
        if (running !== undefined) await this.#stop(stream.id, running);
        continue;
      }
      if (running !== undefined) continue;
      if ((this.#coolDown.get(stream.id) ?? 0) > now) continue;
      let lease: StreamLease | null;
      try {
        lease = await StreamLease.tryAcquire(stream.id, {
          ...this.#options.lease,
          onLost: (reason) => this.#onLost(stream.id, reason),
        });
      } catch (error) {
        this.#emit({ type: "tick_failed", error });
        continue;
      }
      if (lease === null) continue; // another instance runs it
      if (this.#stopped) {
        await lease.release();
        return;
      }
      this.#run(stream, lease);
    }
  }

  #run(stream: StreamRow, lease: StreamLease): void {
    const controller = new AbortController();
    this.#emit({ type: "acquired", streamId: stream.id });
    const done = (async () => {
      try {
        await this.#options.worker(stream, controller.signal);
      } catch (error) {
        if (!controller.signal.aborted) {
          this.#emit({ type: "worker_failed", streamId: stream.id, error });
          const wait = this.#options.retryAfterFailureMs ?? 30_000;
          this.#coolDown.set(stream.id, (this.#options.now ?? Date.now)() + wait);
        }
      } finally {
        // Whatever ended the worker, give the stream up so it can be taken again (here or elsewhere).
        // The stream counts as held until its lock is really released.
        const wasHeld = lease.held;
        if (wasHeld) await lease.release();
        this.#running.delete(stream.id);
        if (wasHeld) this.#emit({ type: "released", streamId: stream.id });
      }
    })();
    this.#running.set(stream.id, { lease, controller, done });
  }

  #onLost(streamId: string, reason: string): void {
    const running = this.#running.get(streamId);
    this.#emit({ type: "lost", streamId, reason });
    // Stop working at once: another instance may already hold the stream.
    running?.controller.abort(new Error(`stream lease lost: ${reason}`));
  }

  async #stop(streamId: string, running: Running): Promise<void> {
    running.controller.abort(new Error("stream stopped"));
    await running.done;
    this.#running.delete(streamId);
  }

  /** Stops every worker, releases every lease and stops ticking. */
  async stop(): Promise<void> {
    this.#stopped = true;
    clearInterval(this.#timer);
    await this.#ticking;
    await Promise.all([...this.#running.entries()].map(([id, running]) => this.#stop(id, running)));
  }

  #emit(event: SupervisorEvent): void {
    this.#options.onEvent?.(event);
  }
}
