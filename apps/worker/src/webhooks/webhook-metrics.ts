// The worker's webhook metrics: fan-out (P6-T04) and delivery attempts (P6-T05). Counters and the
// in-flight gauge are per instance: sum() them. The backlog gauges come from the database, so every instance reports
// the same value: max() them. An alert on the oldest queued event's age catches a stuck fan-out.
import { Counter, Gauge, Histogram, METRIC_PREFIX, type Registry } from "@centrava/observability";

export interface FanOutBacklog {
  readonly events: number;
  readonly oldestAgeSeconds: number;
}

/** How an attempt ended, as a bounded label set (never the URL or the endpoint). */
export type AttemptResult = "succeeded" | "retrying" | "failed" | "dead" | "gone";

export class WebhookMetrics {
  readonly #fannedOut: Counter;
  readonly #deliveriesCreated: Counter;
  readonly #failures: Counter;
  readonly #attempts: Counter<"result">;
  readonly #attemptDuration: Histogram;
  readonly #attemptErrors: Counter;
  readonly #claimErrors: Counter;
  readonly #inFlight: Gauge;

  constructor(registry: Registry, backlog: () => Promise<FanOutBacklog>) {
    const registers = [registry];
    const name = (suffix: string) => `${METRIC_PREFIX}${suffix}`;
    this.#fannedOut = new Counter({
      name: name("webhook_fanout_events_total"),
      help: "Outbox events fanned out to webhook endpoints.",
      registers,
    });
    this.#deliveriesCreated = new Counter({
      name: name("webhook_deliveries_created_total"),
      help: "Webhook deliveries created by the fan-out (one per event and subscribed endpoint).",
      registers,
    });
    this.#failures = new Counter({
      name: name("webhook_fanout_failures_total"),
      help: "Fan-out batches that failed and were retried.",
      registers,
    });
    this.#attempts = new Counter({
      name: name("webhook_delivery_attempts_total"),
      help: "Webhook delivery attempts recorded, by result.",
      labelNames: ["result"],
      registers,
    });
    this.#attemptDuration = new Histogram({
      name: name("webhook_delivery_attempt_duration_seconds"),
      help: "Time from sending a webhook to its response or failure (the deadline is 10 s).",
      buckets: [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
      registers,
    });
    this.#attemptErrors = new Counter({
      name: name("webhook_delivery_record_failures_total"),
      help: "Delivery attempts whose result could not be recorded (the lease expires and the attempt repeats).",
      registers,
    });
    this.#claimErrors = new Counter({
      name: name("webhook_dispatch_claim_failures_total"),
      help: "Failed claims of due deliveries (retried with backoff).",
      registers,
    });
    this.#inFlight = new Gauge({
      name: name("webhook_deliveries_in_flight"),
      help: "Webhook delivery attempts in flight in this instance.",
      registers,
    });

    // Read once per scrape, shared by both gauges. A failed read keeps the previous values, so
    // /metrics keeps answering while the database is away.
    let pending: Promise<FanOutBacklog | undefined> | undefined;
    const read = () => {
      pending ??= backlog()
        .catch(() => undefined)
        .finally(() => {
          setImmediate(() => {
            pending = undefined;
          });
        });
      return pending;
    };
    new Gauge({
      name: name("webhook_fanout_backlog_events"),
      help: "Outbox events waiting to be fanned out.",
      registers,
      async collect() {
        const value = await read();
        if (value !== undefined) this.set(value.events);
      },
    });
    new Gauge({
      name: name("webhook_fanout_oldest_age_seconds"),
      help: "How long the oldest event waiting to be fanned out has waited (0 when none).",
      registers,
      async collect() {
        const value = await read();
        if (value !== undefined) this.set(value.oldestAgeSeconds);
      },
    });
  }

  batch(events: number, deliveries: number): void {
    this.#fannedOut.inc(events);
    this.#deliveriesCreated.inc(deliveries);
  }

  failure(): void {
    this.#failures.inc();
  }

  attempt(result: AttemptResult, durationMs: number): void {
    this.#attempts.inc({ result });
    this.#attemptDuration.observe(durationMs / 1000);
  }

  recordFailure(): void {
    this.#attemptErrors.inc();
  }

  claimFailure(): void {
    this.#claimErrors.inc();
  }

  inFlight(count: number): void {
    this.#inFlight.set(count);
  }
}
