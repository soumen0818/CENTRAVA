# MVP acceptance: every promise and its evidence

> **Checked:** 2026-12-26 (P10-T07) · **Against:** [PRD](prd-mvp.md) §7 (Definition of Done), §3 (requirements)
> and §4 (quality)
> **Scope:** the testnet MVP, run locally and on clean machines in CI. Not hosted yet, not audited, not for real money.

**Result: all 13 items of the Definition of Done are met**, and so is every "Must" requirement. One quality promise
is only partly shown: [Safari](#4-what-this-does-not-show).

## 1. Definition of Done

Each item has an automated test, and each is shown in the demo video (§5). *CI* runs for every change
([`ci.yml`](../../.github/workflows/ci.yml)), *nightly* every night
([`nightly.yml`](../../.github/workflows/nightly.yml)).

| # | Promise | Evidence | Runs in | Video |
|---|---|---|---|---|
| 1 | Organization, environment, destination, customer and deposit address through UI and API | UI: [onboarding.spec.ts](../../apps/web/e2e/onboarding.spec.ts). API: [auth-flow](../../apps/api/test/integration/auth-flow.test.ts) (organization, with its two environments), [destinations](../../apps/api/test/integration/destinations.test.ts), [customers](../../apps/api/test/integration/customers.test.ts), and through the SDK [sdk.test.ts](../../apps/api/test/integration/sdk.test.ts) | CI | 0:05 |
| 2 | The W address decodes back to the contract and routing ID | [muxed-address.test.ts](../../packages/stellar/src/strkey/muxed-address.test.ts): fixed examples (SEP-23, and addresses paid on the testnet in P0) and random ones | CI | 0:29 |
| 3 | A testnet payment is found, checked and credited to the right customer | On the public testnet: [P0 report](../research/p0-report.md), V97 and V99 in the [verification log](../research/verification-log.md). On a private network: [local-network.test.ts](../../apps/indexer/test/integration/local-network.test.ts). Fake, foreign and disabled tokens, failed transactions: [processor.test.ts](../../packages/db/test/integration/processor.test.ts), [stellar-asset-contract.test.ts](../../packages/stellar/src/assets/stellar-asset-contract.test.ts) | CI | 0:38 |
| 4 | A replay creates no second deposit, posting or webhook event | The operators' command over every ledger, after real payments: [local-network.test.ts](../../apps/indexer/test/integration/local-network.test.ts). 5,000 random histories: [processor-property.test.ts](../../packages/db/test/integration/processor-property.test.ts) | CI, nightly | 2:30 |
| 5 | Killing the indexer mid-stream loses and repeats nothing | The real process killed (`SIGKILL`) three times while payments arrive: [local-network.test.ts](../../apps/indexer/test/integration/local-network.test.ts). A failure at every step: [crash-injection.test.ts](../../packages/db/test/integration/crash-injection.test.ts). Outages: [scenarios.test.ts](../../apps/indexer/test/reliability/scenarios.test.ts) | CI, nightly | 2:09 |
| 6 | An unknown routing ID becomes an unmatched deposit in suspense, with an exception | [local-network.test.ts](../../apps/indexer/test/integration/local-network.test.ts); in the dashboard: [operations.spec.ts](../../apps/web/e2e/operations.spec.ts) | CI | 1:20 |
| 7 | An outflow is captured, and reconciliation passes after it | The same two files | CI | 1:38 |
| 8 | Reconciliation finds a mismatch put there on purpose | The same two files, and [reconciliation.test.ts](../../apps/worker/test/integration/reconciliation.test.ts) with an outflow that the network never reported | CI, nightly | 1:56 |
| 9 | The sample app verifies a signed webhook; a repeat has the same event ID | [merchant-example.spec.ts](../../apps/web/e2e/merchant-example.spec.ts), [dispatch.test.ts](../../apps/worker/test/integration/dispatch.test.ts) | CI | 0:57 |
| 10 | Tenant isolation and API key limits | [cross-tenant.test.ts](../../apps/api/test/integration/cross-tenant.test.ts) (every route, by construction), [api-keys.test.ts](../../apps/api/test/integration/api-keys.test.ts), [tenant-context.test.ts](../../packages/db/test/integration/tenant-context.test.ts) | CI | 2:40 |
| 11 | No secrets in the repository | CI job "Secret scan (gitleaks)", over the whole history; only `.env.example` files are tracked | CI | 2:46 |
| 12 | The testnet is unmistakable; nothing implies production readiness | [shell.test.tsx](../../apps/web/components/shell/shell.test.tsx) (the banner), [principal.test.ts](../../apps/api/test/integration/principal.test.ts) (mainnet is off). Every public text was searched for claims of production, audit or compliance: none | CI | 2:56 |
| 13 | A new developer reaches a credited deposit with the documentation | On an empty computer: 8 min 54 s plus reading ([report](../research/fresh-developer-test.md)). The commands on the page are run by [docs-quick-start.spec.ts](../../apps/web/e2e/docs-quick-start.spec.ts) | CI | 3:04 |

## 2. Requirements

All "Must" requirements are met. The four "Should" of the MVP are met as well (FR-ORG-6, FR-DST-4, FR-CUS-4,
FR-DEV-8), and FR-IDX-6 as an operators' command. "Beta" and "Later" ones are not part of the MVP.

| Requirements | Evidence |
|---|---|
| FR-ORG-1, 2, 6, 7: accounts, two-factor, sessions | [auth-flow.test.ts](../../apps/api/test/integration/auth-flow.test.ts), [auth.spec.ts](../../apps/web/e2e/auth.spec.ts), [settings.spec.ts](../../apps/web/e2e/settings.spec.ts) |
| FR-ORG-3: environments, mainnet off | [principal.test.ts](../../apps/api/test/integration/principal.test.ts), [cross-tenant.test.ts](../../apps/api/test/integration/cross-tenant.test.ts) |
| FR-ORG-4, 5: members and roles | [members.test.ts](../../apps/api/test/integration/members.test.ts), [permissions.test.ts](../../packages/schemas/src/access/permissions.test.ts), [route-table.test.ts](../../apps/api/src/http/route-table.test.ts) (no route without a rule) |
| FR-DST-1, 3, 4: destinations, accepted assets, pausing | [destinations.test.ts](../../apps/api/test/integration/destinations.test.ts), [developers.spec.ts](../../apps/web/e2e/developers.spec.ts) |
| FR-DST-2: vault template and its script | [the contract's tests](../../contracts/centrava-vault/src/test.rs), [deploy-vault.test.ts](../../packages/stellar/src/vault/deploy-vault.test.ts) |
| FR-CUS-1 to 5: customers and addresses | [customers.test.ts](../../apps/api/test/integration/customers.test.ts), [operations.spec.ts](../../apps/web/e2e/operations.spec.ts) |
| FR-IDX-1 to 4: reading, evidence, uniqueness, resuming | [ingest.test.ts](../../packages/db/test/integration/ingest.test.ts), [chain-tables.test.ts](../../packages/db/test/integration/chain-tables.test.ts), [scenarios.test.ts](../../apps/indexer/test/reliability/scenarios.test.ts) |
| FR-IDX-5: stops at a gap, never skips | [halt.test.ts](../../packages/db/test/integration/halt.test.ts), [scenarios.test.ts](../../apps/indexer/test/reliability/scenarios.test.ts) |
| FR-IDX-6: replay | [processor.test.ts](../../packages/db/test/integration/processor.test.ts); `pnpm db:replay`, for platform operators only |
| FR-IDX-7: indexer health | [operations.test.ts](../../apps/api/test/integration/operations.test.ts) and the dashboard: position, latest ledger, lag. The number of errors is in Grafana only, for operators: it would tell one business about another's tokens |
| FR-LED-1 to 7: attribution and the ledger | [processor.test.ts](../../packages/db/test/integration/processor.test.ts), [ledger-tables.test.ts](../../packages/db/test/integration/ledger-tables.test.ts), [ledger.property.test.ts](../../packages/ledger/src/ledger.property.test.ts). Balances are always added up from postings; there is no cached copy |
| FR-EXC-1: exceptions | [operations.test.ts](../../apps/api/test/integration/operations.test.ts), [operations.spec.ts](../../apps/web/e2e/operations.spec.ts) |
| FR-REC-1 to 4: reconciliation | [reconciliation.test.ts](../../packages/db/test/integration/reconciliation.test.ts), [reconciliation-runs.test.ts](../../apps/api/test/integration/reconciliation-runs.test.ts) |
| FR-DEV-1: API keys | [api-keys.test.ts](../../apps/api/test/integration/api-keys.test.ts) |
| FR-DEV-2: OpenAPI 3.1 from the code | [document.test.ts](../../packages/schemas/src/openapi/document.test.ts), and CI refuses an outdated copy |
| FR-DEV-3 to 6: webhooks, delivery log, event log | [webhook-endpoints.test.ts](../../apps/api/test/integration/webhook-endpoints.test.ts), [webhook-deliveries.test.ts](../../apps/api/test/integration/webhook-deliveries.test.ts), [dispatch.test.ts](../../apps/worker/test/integration/dispatch.test.ts), [developers.spec.ts](../../apps/web/e2e/developers.spec.ts) |
| FR-DEV-7: TypeScript SDK | [sdk.test.ts](../../apps/api/test/integration/sdk.test.ts), [webhooks.test.ts](../../packages/sdk/src/webhooks.test.ts). Not on npm yet |
| FR-DEV-8: "Send test deposit" | [onboarding.spec.ts](../../apps/web/e2e/onboarding.spec.ts), [customers.test.ts](../../apps/api/test/integration/customers.test.ts) |
| FR-DEV-9, 10: quick start and sample app | items 13 and 9 above |
| FR-AUD-1, 2: audit log | [audit-logs.test.ts](../../apps/api/test/integration/audit-logs.test.ts), [platform-tables.test.ts](../../packages/db/test/integration/platform-tables.test.ts) (append-only), [audit-actions.test.ts](../../packages/schemas/src/audit/audit-actions.test.ts) (the list equals the documented one) |
| FR-SEC-1: rate limits | [rate-limit.test.ts](../../apps/api/test/integration/rate-limit.test.ts) |
| FR-SEC-2: confirmation of sensitive actions | [developers.test.tsx](../../apps/web/components/developers/developers.test.tsx) (type the name), [developers.spec.ts](../../apps/web/e2e/developers.spec.ts) (old sign-in) |

## 3. Quality

| Requirement | Evidence |
|---|---|
| NFR-1 Correctness | items 4 and 5 above |
| NFR-2 Precision | [amount.test.ts](../../packages/core/src/money/amount.test.ts); columns are `NUMERIC(39,0)`; no floating point where money is counted |
| NFR-3 Latency, p95 < 10 s | **2.8 s on the public testnet**: 122 payments in 16 ledgers, all credited, half within 1.7 s, the slowest after 2.8 s (2026-12-26, V99). With 100,000 past deposits and a simulated network, every night: [deposit-latency.test.ts](../../apps/indexer/test/performance/deposit-latency.test.ts) |
| NFR-4 Isolation | item 10 above |
| NFR-5 Availability | [scenarios.test.ts](../../apps/indexer/test/reliability/scenarios.test.ts), [lost-connections.test.ts](../../packages/db/test/integration/lost-connections.test.ts) |
| NFR-6 Accessibility | [accessibility.spec.ts](../../apps/web/e2e/accessibility.spec.ts) and a check of every page in both themes. Automated checks and keyboard runs; nobody has tried it with a screen reader |
| NFR-7 Security | [our own review](../security/asvs-l2-review.md) against OWASP ASVS level 2; dependencies scanned daily |
| NFR-8 Observability | [error-logging.test.ts](../../apps/api/src/http/error-logging.test.ts), [request-tracing.test.ts](../../packages/observability/src/request-tracing.test.ts), `pnpm monitoring:check` |
| NFR-9 Portability | [check-selfhost.sh](../../scripts/check-selfhost.sh) on clean amd64 and arm64 machines, nightly |
| NFR-10 Browsers | All browser tests in Chromium (Chrome, Edge) for every change; in Firefox and WebKit (Safari's engine) every night |

## 4. What this does not show

- **Safari itself.** WebKit on Linux is Safari's engine, not Safari on a Mac or an iPhone. Somebody should open the
  dashboard there once before the release.
- **A hosted service.** What needs a host (backups that leave the machine, the dead man's switch, 14 security items) belongs
  to P10-T04.
- **A real newcomer.** The test on the empty computer was done by an agent.
- **An independent view.** All of this is our own work. An external security test comes before mainnet (P12).

## 5. The demo video

`pnpm demo:record` (needs `pnpm dev:infra`, ffmpeg and gitleaks; a few minutes) runs the real system against a private
Stellar network and records all 13 items: `demo-output/centrava-mvp-demo.mp4`, with chapters. The script
([mvp.demo.ts](../../apps/web/e2e/demo/mvp.demo.ts)) checks what it shows, so a broken promise stops the recording.

This one is evidence, item by item. The film for visitors, at the top of the [README](../../README.md), comes from
`pnpm demo:film` ([product.demo.ts](../../apps/web/e2e/demo/product.demo.ts)), and checks what it shows in the same way.
It lasts 3 min 18 s; waiting times and secrets are cut out. The video is not kept in git; it will be attached to the release (P10-T08).

## 6. What the check found

| Found | Done |
|---|---|
| Logs had no trace ID, and tracing recorded nothing, although the PRD and our documents said so (NFR-8) | One trace ID per API request, taken from the caller's `traceparent` or new, on every log line; optional export of one span per request |
| No test killed the real indexer process; failures were only simulated inside it | A test that kills it three times between storing and booking a payment, and then replays everything |
| Browser tests ran in Chromium only (NFR-10) | Firefox and WebKit, every night |
| The speed on the testnet was an estimate (NFR-3) | Measured |
| The example shop's security policy blocked the browser's request for its icon (seen in Firefox) | Allowed from the shop itself |
| WebKit's first nights failed 12 tests (2026-12-26 and 27). In 11 of them only the test was wrong: it counted a style that Playwright adds for its own picture | No such pictures in WebKit; the check of our policy is as strict as before |
| The 12th was real: in the dark theme WebKit writes the example shop's buttons white on light grey | The shop sets its own button colours |
| The README named a webhook event that does not exist (`deposit.confirmed`) | `deposit.credited` |
