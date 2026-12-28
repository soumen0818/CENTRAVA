// Request rate limits (P5-T06, api-guidelines.md §9, threat model D1). Applied by the global
// `AccessGuard`:
//
// - `api_key` / `member`: every authenticated request takes a token from its caller's bucket (the
//   API key, or the signed-in member). Default 100 at once, 25 per second sustained.
// - `ip`: public routes take a token from the client address's bucket.
// - `auth_failure`: every *failed* authentication (bad, revoked or expired key, no session) takes a
//   token from a second bucket per address. An address whose failure bucket is empty is refused
//   before its credentials are even looked up, which keeps floods off the database. Same sizes as
//   `ip`, but separate, so browsing public pages never counts as failing.
//
// Responses carry the IETF RateLimit header fields (draft-ietf-httpapi-ratelimit-headers-12):
// `RateLimit-Policy: "api_key";q=100;w=4` and `RateLimit: "api_key";a=99;w=1`; a refusal is
// `429 rate_limited` with `Retry-After`. Buckets are per API process (see token-bucket.ts).
import { Inject, Injectable } from "@nestjs/common";
import type { Response } from "express";
import type { Principal } from "../../auth/principal.js";
import { API_ENV, type ApiEnv } from "../../config/env.js";
import { ApiError } from "../api-error.js";
import { clientKey } from "./client-key.js";
import { type BucketPolicy, type BucketResult, TokenBuckets } from "./token-bucket.js";

export const RATE_LIMIT_POLICY_HEADER = "RateLimit-Policy";
export const RATE_LIMIT_HEADER = "RateLimit";

/** `"name";q=<burst>;w=<seconds to refill from empty>` */
export function policyHeader(policy: BucketPolicy): string {
  return `"${policy.name}";q=${policy.burst};w=${Math.max(1, Math.ceil(policy.burst / policy.perSecond))}`;
}

/** `"name";a=<tokens left>;w=<seconds until full>` */
export function stateHeader(policy: BucketPolicy, result: BucketResult): string {
  return `"${policy.name}";a=${result.remaining};w=${result.resetSeconds}`;
}

@Injectable()
export class RateLimiter {
  private readonly apiKeys: TokenBuckets;
  private readonly members: TokenBuckets;
  private readonly addresses: TokenBuckets;
  private readonly failures: TokenBuckets;

  constructor(@Inject(API_ENV) env: ApiEnv) {
    const principal = { burst: env.RATE_LIMIT_BURST, perSecond: env.RATE_LIMIT_PER_SECOND };
    this.apiKeys = new TokenBuckets({ name: "api_key", ...principal });
    this.members = new TokenBuckets({ name: "member", ...principal });
    const address = { burst: env.RATE_LIMIT_IP_BURST, perSecond: env.RATE_LIMIT_IP_PER_SECOND };
    this.addresses = new TokenBuckets({ name: "ip", ...address });
    this.failures = new TokenBuckets({ name: "auth_failure", ...address });
  }

  /** One request by an authenticated caller. */
  principal(principal: Principal, response: Response): void {
    if (principal.actor.type === "api_key") this.take(this.apiKeys, principal.actor.apiKeyId, response);
    else this.take(this.members, `${principal.actor.userId}:${principal.orgId}`, response);
  }

  /** One request to a public route. */
  address(ip: string | undefined, response: Response): void {
    this.take(this.addresses, clientKey(ip), response);
  }

  /** Before authenticating: refuse an address that has used up its budget of failures. */
  checkFailures(ip: string | undefined, response: Response): void {
    if (this.failures.peek(clientKey(ip))) return;
    this.take(this.failures, clientKey(ip), response);
  }

  /** A failed authentication costs the address a token. */
  chargeFailure(ip: string | undefined, response: Response): void {
    const result = this.failures.take(clientKey(ip));
    this.setHeaders(this.failures.policy, result, response);
  }

  private take(buckets: TokenBuckets, key: string, response: Response): void {
    const result = buckets.take(key);
    this.setHeaders(buckets.policy, result, response);
    if (!result.allowed) {
      throw new ApiError("rate_limited", `Too many requests. Retry in ${result.retryAfterSeconds} s.`, {
        headers: { "Retry-After": String(result.retryAfterSeconds) },
      });
    }
  }

  private setHeaders(policy: BucketPolicy, result: BucketResult, response: Response): void {
    response.setHeader(RATE_LIMIT_POLICY_HEADER, policyHeader(policy));
    response.setHeader(RATE_LIMIT_HEADER, stateHeader(policy, result));
  }
}
