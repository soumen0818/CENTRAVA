// Samples the database and the RPC every few seconds for metrics and readiness (plan P4-T08).
// Probes and scrapes read the last sample, so they never wait on (or add load to) the database
// or the RPC, and a stuck sampler shows up as a stale sample.
import type { IndexerSnapshot } from "@centrava/db";
import type { ChainHealth } from "@centrava/stellar";
import type { IndexerMetrics } from "./indexer-metrics.js";

/** A stream holder further behind than this is not ready (about 5 minutes; the lag alert). */
export const READY_MAX_LAG_LEDGERS = 60;
export const DEFAULT_SAMPLE_INTERVAL_MS = 5_000;

export interface IndexerMonitorDeps {
  readonly snapshot: () => Promise<IndexerSnapshot>;
  readonly chainHealth: () => Promise<ChainHealth>;
  /** Streams this instance holds a lease on right now. */
  readonly heldStreamIds: () => readonly string[];
  readonly processorHeld: () => boolean;
  readonly metrics: IndexerMetrics;
  /** Called when a part starts or stops failing (not on every failed sample). */
  readonly onProblem?: (part: "database" | "rpc", error: unknown | null) => void;
  readonly intervalMs?: number;
  readonly maxLagLedgers?: number;
  readonly now?: () => number;
}

export interface Readiness {
  readonly ready: boolean;
  /** "ok" or what is wrong, per check. */
  readonly checks: Readonly<Record<"database" | "rpc" | "sample" | "lag", string>>;
  /** What this instance does now. A standby (no lease) is ready: it takes over when needed. */
  readonly role: { readonly streams: readonly number[]; readonly processor: boolean };
  readonly lagLedgers: Readonly<Record<string, number>>;
}

interface Part<T> {
  readonly ok: boolean;
  readonly value: T | undefined;
  readonly error: unknown;
}

export class IndexerMonitor {
  readonly #deps: IndexerMonitorDeps;
  readonly #intervalMs: number;
  #database: Part<IndexerSnapshot> | undefined;
  #rpc: Part<ChainHealth> | undefined;
  #sampledAt: number | undefined;
  #timer: NodeJS.Timeout | undefined;
  #sampling: Promise<void> | undefined;

  constructor(deps: IndexerMonitorDeps) {
    this.#deps = deps;
    this.#intervalMs = deps.intervalMs ?? DEFAULT_SAMPLE_INTERVAL_MS;
  }

  start(): void {
    void this.sample();
    this.#timer = setInterval(() => void this.sample(), this.#intervalMs);
    this.#timer.unref();
  }

  async stop(): Promise<void> {
    clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#sampling;
  }

  /** One sample of both sources; never two at once, never throws. */
  sample(): Promise<void> {
    this.#sampling ??= this.#sampleOnce().finally(() => {
      this.#sampling = undefined;
    });
    return this.#sampling;
  }

  async #sampleOnce(): Promise<void> {
    const deps = this.#deps;
    const [database, rpc] = await Promise.all([settle(deps.snapshot()), settle(deps.chainHealth())]);
    this.#report("database", this.#database, database);
    this.#report("rpc", this.#rpc, rpc);
    this.#database = database;
    this.#rpc = rpc;
    this.#sampledAt = this.#now();
    deps.metrics.dependencyUp("database", database.ok);
    deps.metrics.dependencyUp("rpc", rpc.ok);
    if (rpc.value !== undefined) deps.metrics.applyChain(rpc.value);
    // Without the database there is nothing new to publish; the old values stay until it is back.
    if (database.value !== undefined) deps.metrics.applySample(database.value, rpc.value ?? null);
  }

  #report(part: "database" | "rpc", before: Part<unknown> | undefined, after: Part<unknown>): void {
    const wasOk = before?.ok ?? true;
    if (wasOk !== after.ok) this.#deps.onProblem?.(part, after.ok ? null : after.error);
  }

  readiness(): Readiness {
    const held = new Set(this.#deps.heldStreamIds());
    const snapshot = this.#database?.value;
    const chain = this.#rpc?.value;
    const groups = (snapshot?.streams ?? []).filter((s) => held.has(s.id));
    const role = { streams: groups.map((s) => s.destinationGroup), processor: this.#deps.processorHeld() };

    let sample = "ok";
    if (this.#sampledAt === undefined) sample = "starting: no sample yet";
    else if (this.#now() - this.#sampledAt > this.#intervalMs * 3) sample = "stale: the sampler is stuck";

    const lagLedgers: Record<string, number> = {};
    const behind: string[] = [];
    const maxLag = this.#deps.maxLagLedgers ?? READY_MAX_LAG_LEDGERS;
    if (chain !== undefined) {
      for (const stream of groups) {
        if (stream.watches === 0) continue; // nothing to read: idle, not behind
        // A held stream without a cursor has not stored its first page: it is behind by definition.
        const lag = chain.latestLedger - (stream.cursorLedger ?? chain.oldestLedger - 1);
        lagLedgers[String(stream.destinationGroup)] = Math.max(0, lag);
        if (lag > maxLag) behind.push(`stream ${stream.destinationGroup} is ${lag} ledgers behind`);
      }
    }

    const checks = {
      // Details go to the log (onProblem), not into the HTTP body.
      database: this.#database?.ok === false ? "unreachable" : "ok",
      rpc: this.#rpc?.ok === false ? "unreachable" : "ok",
      sample,
      lag: behind.length === 0 ? "ok" : `behind: ${behind.join("; ")} (limit ${maxLag})`,
    };
    const ready = Object.values(checks).every((value) => value === "ok");
    return { ready, checks, role, lagLedgers };
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }
}

async function settle<T>(promise: Promise<T>): Promise<Part<T>> {
  try {
    return { ok: true, value: await promise, error: undefined };
  } catch (error) {
    return { ok: false, value: undefined, error };
  }
}
