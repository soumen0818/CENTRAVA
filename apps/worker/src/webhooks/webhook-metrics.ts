// The worker's webhook metrics (P6-T04; delivery metrics join with the dispatcher, P6-T05). Counters
// are per instance: sum() them. The backlog gauges come from the database, so every instance reports
// the same value: max() them. An alert on the oldest queued event's age catches a stuck fan-out.
import { Counter, Gauge, METRIC_PREFIX, type Registry } from "@centrava/observability";

export interface FanOutBacklog {
  readonly events: number;
  readonly oldestAgeSeconds: number;
}

export class WebhookMetrics {
  readonly #fannedOut: Counter;
  readonly #deliveriesCreated: Counter;
  readonly #failures: Counter;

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
}
