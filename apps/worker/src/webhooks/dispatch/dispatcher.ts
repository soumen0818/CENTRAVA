// The webhook dispatcher (P6-T05, webhooks.md §5): sends claimed deliveries and records the result.
//
// Per attempt: build the body (the event envelope, the same JSON the event API returns), sign it with
// the endpoint's secret (both secrets during a rotation overlap) and the current time, send it with
// the SSRF-safe client (address checked and pinned, no redirects, 10 s deadline, 2 KB of response
// kept), decide the outcome (delivery-policy.ts), and record it. `webhook-id` is the event's public
// ID, the same on every attempt and every endpoint, so receivers can deduplicate on it.
//
// Plaintext secrets exist only in this function's memory for the length of one attempt; nothing here
// logs them, the URL's path or query, or the body.
import {
  DEFAULT_WEBHOOK_TARGET_POLICY,
  DEVELOPMENT_WEBHOOK_TARGET_POLICY,
  type HostResolver,
  type SecretBox,
  webhookHeaders,
} from "@centrava/core/webhooks";
import {
  type ClaimedDelivery,
  claimDueDeliveries,
  eventEnvelope,
  recordDeliveryAttempt,
  type SystemDatabase,
} from "@centrava/db";
import { type SafeFetchResult, safeFetch } from "../http/safe-fetch.js";
import { type AttemptOutcome, decideOutcome } from "./delivery-policy.js";

export const WEBHOOK_USER_AGENT = "Centrava-Webhooks/1.0";

export interface AttemptReport {
  readonly delivery: ClaimedDelivery;
  readonly attemptNumber: number;
  readonly outcome: AttemptOutcome;
  readonly durationMs: number;
  /** False when another worker had already recorded this attempt (an expired lease). */
  readonly recorded: boolean;
}

export interface DispatcherOptions {
  readonly database: SystemDatabase;
  readonly secretBox: SecretBox;
  /** Testnet endpoints may use http:// and private addresses (local development only). */
  readonly allowHttpOnTestnet: boolean;
  readonly resolver?: HostResolver;
  readonly timeoutMs?: number;
  /** Injected in tests: the clock for signing, scheduling and leases; jitter. */
  readonly clock?: () => Date;
  readonly random?: () => number;
  readonly fetch?: typeof safeFetch;
}

export class Dispatcher {
  readonly #options: DispatcherOptions;

  constructor(options: DispatcherOptions) {
    this.#options = options;
  }

  #now(): Date {
    return this.#options.clock?.() ?? new Date();
  }

  /** Leases up to `limit` due deliveries (at most 10 in flight per endpoint). */
  claim(limit: number): Promise<ClaimedDelivery[]> {
    return claimDueDeliveries(this.#options.database, { now: this.#now(), limit });
  }

  /** One attempt: sign, send, decide, record. Throws only if recording fails (the lease then expires). */
  async attempt(delivery: ClaimedDelivery): Promise<AttemptReport> {
    const options = this.#options;
    const attemptedAt = this.#now();
    const attemptNumber = delivery.attemptCount + 1;
    const result = await this.#send(delivery, attemptedAt);
    const durationMs = "durationMs" in result ? result.durationMs : 0;
    const outcome = decideOutcome(
      result,
      attemptNumber,
      this.#now(),
      (options.random ?? Math.random)(),
      delivery.manual,
    );
    const recorded = await recordDeliveryAttempt(options.database, delivery, {
      attemptedAt,
      durationMs,
      responseStatus: outcome.responseStatus,
      responseBodyExcerpt: outcome.responseBodyExcerpt,
      errorCode: outcome.errorCode,
      status: outcome.status,
      nextAttemptAt: outcome.nextAttemptAt,
      endpointGone: outcome.endpointGone,
    });
    return { delivery, attemptNumber, outcome, durationMs, recorded };
  }

  async #send(
    delivery: ClaimedDelivery,
    now: Date,
  ): Promise<SafeFetchResult | { readonly kind: "unsigned"; readonly errorCode: string }> {
    const options = this.#options;
    const envelope = eventEnvelope(delivery.event);
    const body = JSON.stringify(envelope);

    let secrets: string[];
    try {
      const context = { orgId: delivery.orgId, environment: delivery.environment, endpointId: delivery.endpoint.id };
      secrets = [options.secretBox.open(delivery.endpoint.secretCiphertext, context)];
      if (delivery.endpoint.previousSecretCiphertext !== null) {
        secrets.push(options.secretBox.open(delivery.endpoint.previousSecretCiphertext, context));
      }
    } catch {
      // A wrong or rotated KEK, or a damaged row: an operator problem, retried until it is fixed.
      return { kind: "unsigned", errorCode: "secret_unavailable" };
    }

    const signed = webhookHeaders({ id: envelope.id, timestamp: Math.floor(now.getTime() / 1000), body, secrets });
    const development = options.allowHttpOnTestnet && delivery.environment === "testnet";
    return (options.fetch ?? safeFetch)(
      {
        url: delivery.endpoint.url,
        headers: {
          ...signed,
          "content-type": "application/json",
          "user-agent": WEBHOOK_USER_AGENT,
        },
        body,
      },
      {
        policy: development ? DEVELOPMENT_WEBHOOK_TARGET_POLICY : DEFAULT_WEBHOOK_TARGET_POLICY,
        ...(options.resolver === undefined ? {} : { resolver: options.resolver }),
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      },
    );
  }
}
