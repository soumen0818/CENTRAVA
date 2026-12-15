# ADR-0010: Webhooks follow the Standard Webhooks spec

- **Status:** Proposed
- **Date:** 2026-12-15

## Context
Spec §11.2 requires HMAC-SHA256 over the raw body with timestamp and event ID, a documented
header format, constant-time verification, stale-timestamp rejection and secret rotation.

## Decision
Adopt the open Standard Webhooks specification: headers `webhook-id`, `webhook-timestamp`,
`webhook-signature` (`v1,<base64 HMAC-SHA256("{id}.{ts}.{body}")>`, space-separated for
rotation), secrets `whsec_…`. Secrets stored encrypted (AES-256-GCM envelope), not hashed.
Mandatory SSRF protection for endpoint URLs.

## Consequences
- Integrators can use existing verification libraries in many languages.
- Our SDK's verifier is tested against the reference implementation.

## Alternatives considered
- A custom `Centrava-Signature` header (Stripe-style): equivalent security, but no ecosystem
  reuse.
