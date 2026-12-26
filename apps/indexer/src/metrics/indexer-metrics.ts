// The indexer's Prometheus metrics (plan P4-T08, indexer-and-processing §8). Gauges about the
// network and its streams come from the database and the RPC, so every instance (holder or
// standby) reports the same values: aggregate them with max() in alerts. Counters and the lease
// gauge are per instance: sum() them.
import type { IndexerSnapshot, ProcessBatchResult } from "@centrava/db";
import { schema } from "@centrava/db";
import { Counter, Gauge, Histogram, METRIC_PREFIX, type Registry } from "@centrava/observability";
import type { ChainHealth } from "@centrava/stellar";

const STREAM_STATUSES = schema.streamStatus.enumValues;

export type RpcMethod = "getHealth" | "getEvents";

/** What the indexer cannot work without. */
export type Dependency = "database" | "rpc";

/** The leases this instance holds now. */
export type LeaseSource = () => { readonly streams: number; readonly processor: boolean };

export class IndexerMetrics {
  readonly #network: string;
  readonly #latestLedger: Gauge;
  readonly #cursorLedger: Gauge;
  readonly #lag: Gauge;
  readonly #headroom: Gauge;
  readonly #pending: Gauge;
  readonly #streamStatus: Gauge;
  readonly #events: Counter;
  readonly #deposits: Counter;
  readonly #divergences: Counter;
  readonly #creditDelay: Histogram;
  readonly #rpcDuration: Histogram;
  readonly #dependencyUp: Gauge;
  #leaseSource: LeaseSource | undefined;

  constructor(registry: Registry, network: string) {
    this.#network = network;
    const registers = [registry];
    const name = (suffix: string) => `${METRIC_PREFIX}${suffix}`;
    this.#latestLedger = new Gauge({
      name: name("indexer_latest_network_ledger"),
      help: "Latest ledger the Stellar RPC reports.",
      labelNames: ["network"],
      registers,
    });
    this.#cursorLedger = new Gauge({
      name: name("indexer_cursor_ledger"),
      help: "Last ledger the stream has fully stored.",
      labelNames: ["network", "stream"],
      registers,
    });
    this.#lag = new Gauge({
      name: name("indexer_lag_ledgers"),
      help: "Ledgers between the network's latest ledger and the stream's cursor (about 5 s each).",
      labelNames: ["network", "stream"],
      registers,
    });
    this.#headroom = new Gauge({
      name: name("indexer_retention_headroom_ledgers"),
      help: "Ledgers left before the stream's next ledger falls out of the RPC's retention window.",
      labelNames: ["network", "stream"],
      registers,
    });
    this.#pending = new Gauge({
      name: name("processor_pending_events"),
      help: "Stored events waiting for the processor.",
      labelNames: ["network"],
      registers,
    });
    this.#streamStatus = new Gauge({
      name: name("stream_status"),
      help: "1 for the stream's current status, 0 for the others.",
      labelNames: ["network", "stream", "status"],
      registers,
    });
    const metrics = this;
    new Gauge({
      name: name("indexer_leases_held"),
      help: "Leases this instance holds: streams it ingests, and 1 or 0 for the processor.",
      labelNames: ["network", "lease"],
      registers,
      // Read at scrape time: a takeover shows at once, not at the next sample.
      collect() {
        const held = metrics.#leaseSource?.();
        if (held === undefined) return;
        this.set({ network, lease: "stream" }, held.streams);
        this.set({ network, lease: "processor" }, held.processor ? 1 : 0);
      },
    });
    this.#events = new Counter({
      name: name("processor_events_total"),
      help: "Events handled by this instance's processor, by result.",
      labelNames: ["result"],
      registers,
    });
    this.#deposits = new Counter({
      name: name("deposits_total"),
      help: "Deposits recorded by this instance (replays that change nothing are not counted).",
      labelNames: ["network", "attribution"],
      registers,
    });
    this.#divergences = new Counter({
      name: name("processor_replay_divergences_total"),
      help: "Recorded deposits or outflows that a replay contradicted (replay_divergence exceptions).",
      labelNames: ["network"],
      registers,
    });
    this.#creditDelay = new Histogram({
      name: name("deposit_credit_delay_seconds"),
      help: "From the close of a payment's ledger until its deposit is credited (also after an outage or a replay).",
      buckets: [1, 2, 3, 5, 10, 20, 30, 60, 300, 3600],
      registers,
    });
    this.#rpcDuration = new Histogram({
      name: name("rpc_request_duration_seconds"),
      help: "Stellar RPC calls made by the indexer, including retries and fallbacks.",
      labelNames: ["method", "outcome"],
      buckets: [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
      registers,
    });
    this.#dependencyUp = new Gauge({
      name: name("indexer_dependency_up"),
      help: "1 when the last sample reached the database or the Stellar RPC, 0 when it did not.",
      labelNames: ["network", "dependency"],
      registers,
    });
    // Counters start at 0, so rate() and increase() work from the first scrape.
    for (const result of ["processed", "ignored", "failed", "retry"]) this.#events.inc({ result }, 0);
    for (const attribution of ["attributed", "unmatched"]) this.#deposits.inc({ network, attribution }, 0);
    this.#divergences.inc({ network }, 0);
  }

  /** Publishes a sample. `chain` is null when the RPC did not answer: lag and headroom are left out. */
  applySample(snapshot: IndexerSnapshot, chain: ChainHealth | null): void {
    const network = this.#network;
    // Streams can disappear (a new epoch after a reset): start from empty so no stale series stays.
    this.#cursorLedger.reset();
    this.#lag.reset();
    this.#headroom.reset();
    this.#streamStatus.reset();
    this.#pending.set({ network }, snapshot.pendingEvents);
    for (const stream of snapshot.streams) {
      const labels = { network, stream: String(stream.destinationGroup) };
      for (const status of STREAM_STATUSES) {
        this.#streamStatus.set({ ...labels, status }, stream.status === status ? 1 : 0);
      }
      if (stream.cursorLedger === null) continue;
      this.#cursorLedger.set(labels, stream.cursorLedger);
      if (chain === null) continue;
      this.#lag.set(labels, Math.max(0, chain.latestLedger - stream.cursorLedger));
      // The next ledger to read is cursor + 1; it stays readable while it is >= oldestLedger.
      this.#headroom.set(labels, stream.cursorLedger + 1 - chain.oldestLedger);
    }
  }

  /**
   * While the RPC is down the network's latest ledger is unknown, so there is no lag to alert on; while
   * the database is down the other gauges keep their last values. This one says so.
   */
  dependencyUp(dependency: Dependency, up: boolean): void {
    this.#dependencyUp.set({ network: this.#network, dependency }, up ? 1 : 0);
  }

  applyChain(chain: ChainHealth): void {
    this.#latestLedger.set({ network: this.#network }, chain.latestLedger);
  }

  trackLeases(source: LeaseSource): void {
    this.#leaseSource = source;
  }

  recordBatch(result: ProcessBatchResult): void {
    const network = this.#network;
    this.#events.inc({ result: "processed" }, result.processed);
    this.#events.inc({ result: "ignored" }, result.ignored);
    this.#events.inc({ result: "failed" }, result.failed);
    this.#deposits.inc({ network, attribution: "attributed" }, result.booked.attributedDeposits);
    this.#deposits.inc({ network, attribution: "unmatched" }, result.booked.unmatchedDeposits);
    this.#divergences.inc({ network }, result.booked.divergences);
  }

  /** A deposit whose ledger closed then was credited now. */
  recordCredit(ledgerClosedAt: Date, now = Date.now()): void {
    this.#creditDelay.observe(Math.max(0, now - ledgerClosedAt.getTime()) / 1_000);
  }

  /** An event failed and will be tried again (not yet counted against it as `failed`). */
  recordRetry(): void {
    this.#events.inc({ result: "retry" });
  }

  observeRpc(method: RpcMethod, seconds: number, outcome: "ok" | "error"): void {
    this.#rpcDuration.observe({ method, outcome }, seconds);
  }
}
