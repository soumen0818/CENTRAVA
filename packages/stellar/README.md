# @centrava/stellar

Stellar codec, routing strategies, versioned event decoders and chain sources.

| | |
|---|---|
| **Status** | Done: network configuration and startup check (P3-T01), address codec (P3-T02), routing strategies and ID allocator (P3-T03), SAC ID derivation and asset verification (P3-T04), event decoder v1 (P3-T05), chain source with retries and a fake chain for tests (P3-T06), vault deploy command (P3-T08), local-network integration test (P3-T09), publish-ready packaging (P3-T10), on-chain balance reader (P8-T01). Phase 3 done ([plan](../../docs/plan/implementation-plan.md)). |
| **May import** | core (+ @stellar/stellar-sdk) ([module boundaries](../../docs/engineering/repository-structure.md#2-module-boundaries-enforced-by-dependency-cruiser-in-ci)) |
| **Visibility** | workspace copy is `private: true`; the publish-ready build in `publish/` (ADR-0018) is Apache-2.0 and not published yet |
| **Licence** | Apache-2.0 ([LICENSE](LICENSE), ADR-0013) |

## What it provides

| Export | What it does |
|---|---|
| `networkConfig({ network, rpcUrls? })` | passphrase, network ID (`stellar:testnet`), RPC URLs (default per network; none for mainnet) |
| `verifyNetwork(config)` | startup check: every RPC must report the expected passphrase and protocol ≥ 30; throws `NetworkCheckError` with a `reason` |
| `createRpcClient(config, url)` | an SDK `rpc.Server`; plain http only for the local network |
| `rpcOrigin(url)` | the part of an RPC URL that is safe to log |
| `encodeMuxedContract(C…, id)` / `decodeMuxedContract(W…)` | W addresses (CAP-84): contract + 64-bit routing ID |
| `encodeMuxedAccount(G…, id)` / `decodeMuxedAccount(M…)` | M addresses: account + 64-bit routing ID |
| `parseAddress(a)`, `baseAddress(a)`, `addressKind(a)` | split or classify any G, M, C or W address; base is what token events carry in `to` |
| `parseU64(text)`, `assertU64(id)`, `U64_MAX` | routing IDs between canonical decimal strings and `bigint` |
| `randomRoutingId()` | a uniformly random routing ID in [1, 2^63−1] from the platform CSPRNG |
| `allocateRoutingId(attempt)` | retries `attempt(id)` with fresh IDs while it reports `{ taken: true }`; `conflict` after 5 |
| `isRoutingId(id)`, `assertRoutingId(id)`, `ROUTING_ID_MIN/MAX` | the allocation range, for IDs we store or encode |
| `muxedContractStrategy` (MVP), `muxedAccountStrategy`, `memoIdStrategy` (beta) | turn a destination + routing ID into the `deposit_addresses` fields |
| `routingStrategy(id)`, `availableStrategies({ includeBeta })` | look up strategies; beta ones only when asked |
| `deriveSacContractId(asset, passphrase)` | the official SAC contract ID (C…) of XLM or CODE:ISSUER on a network; pure |
| `verifySacContractId(asset, contractId, passphrase)` | `ok` only if the contract is that asset's SAC on that network (fake-token defence) |
| `contractExecutableKind(rpc, contractId)` | what is deployed there: `stellar_asset`, `wasm`, `external_ref` or `not_found` |
| `nativeAsset()`, `classicAsset(code, issuer)`, `parseSep11Asset(text)`, `sep11String(asset)` | assets and their SEP-11 strings (`native`, `CODE:ISSUER`) |
| `isNativeLookalike(asset)` | a credit asset coded "XLM": not real XLM, refused by the catalogue |
| `contractExecutable(rpc, contractId)` | what runs at a contract ID, with the Wasm hash for custom contracts (deployment checks) |
| `deployVault` (internal, not exported) | the checked vault deployment behind `pnpm stellar:deploy-vault` (`src/vault/`, `src/cli/`); it needs the repository's contracts folder, so it is not part of the published API |
| `STELLAR_NETWORKS`, `STELLAR_PASSPHRASES` | network names and passphrases (from the SDK's `Networks`) |
| `DomainError`, `isDomainError`, `ok`, `err`, `Result` | re-exported, so code outside the monorepo can recognise this package's errors and results |
| `decodeEvent(raw, version?)` | turns one stored token event (base64 XDR) into `ok` (transfer, mint, burn, clawback), `skip` or `error`; never throws |
| `rawChainEventFromRpc(event)` | maps an RPC raw `getEvents` event to the stored form |
| `CURRENT_DECODER_VERSION`, `DECODER_VERSIONS` | decoder versions; old ones stay so replays decode identically |
| `createRpcBalanceReader(config)` / `RpcBalanceReader` | `readBalance({ tokenContractId, holder })`: the exact on-chain balance and the ledger it is true for, for reconciliation; nothing is signed or sent, and a failed read throws |
| `createRpcEventSource(config)` / `RpcEventSource` | `health()` and `fetchEvents()` over the configured RPCs: checked pages, retries with backoff, failover |
| `ChainSourceError` (`kind`, `retryable`) | `retention_gap` (halt, never skip), `ahead_of_node`, `unavailable`, `invalid_response`, `invalid_request`, `rejected`, `simulation_failed` (balance reads) |
| `destinationFilter(address)`, `groupDestinations(list)` | the 5-pattern filter per watched destination; 5 destinations per request |
| `parseCursor`, `endOfLedgerCursor`, `compareCursors` | cursors → `nextLedger` (gap checks) |
| `withRetry`, `backoffDelay` | exponential backoff with full jitter, Retry-After honoured |

### Test doubles: `@centrava/stellar/testing`

`FakeChain` is an in-memory RPC that follows the observed stellar-rpc rules (10,000-ledger scan
window, cursor forms, error codes). `FakeChainSource` is the real `RpcEventSource` on top of it, and `FakeBalanceReader` the real `RpcBalanceReader`.
Scenarios: `closeLedgers`, `pruneBefore` (retention gap), `resetNetwork`, `failNext(...)`
(timeout, HTTP 429/503/401, JSON-RPC error), `delayMs`, `lagBy`, `repeatPreviousEventsOnce`,
`hideEvents`. `fakeTransferEvent` builds real CAP-67 transfer events. Test code only.

```ts
import { FakeChain, FakeChainSource, fakeTransferEvent } from "@centrava/stellar/testing";

const chain = new FakeChain({ latestLedger: 1_000 }).addEvents(fakeTransferEvent({ ledger: 990, ... }));
const source = new FakeChainSource(chain);
chain.failNext("timeout"); // retried
chain.pruneBefore(2_000);  // next fetch from an old cursor → ChainSourceError "retention_gap"
```

```ts
import { networkConfig, verifyNetwork } from "@centrava/stellar";

const config = networkConfig({ network: env.STELLAR_NETWORK, rpcUrls: env.STELLAR_RPC_URLS });
const { unreachable } = await verifyNetwork(config); // throws: refuse to start
if (unreachable.length > 0) logger.warn({ unreachable }, "fallback RPC not answering");
```

### Address codec rules

- Routing IDs are **`bigint` only**. A JS `number` is refused, even through a cast: above 2^53 it
  silently changes value, which would credit the wrong customer.
- Input is strict (no trimming, no case folding) and must be exactly the kind asked for.
- Every encoded address is decoded again and compared before it is returned.
- Refusals are `DomainError("validation_failed")` with `details.reason` and never contain the
  input, so a pasted secret seed cannot reach logs.
- Golden fixtures in `test/fixtures/muxed-addresses.ts` come from SEP-23, real testnet payments,
  and the pinned SDK ([stellar-integration §3.2](../../docs/architecture/stellar-integration.md)).

```ts
import { encodeMuxedContract, parseAddress } from "@centrava/stellar";

const w = encodeMuxedContract(vaultContractId, 1001n); // "W…"
parseAddress(w); // { kind: "muxed_contract", base: vaultContractId, id: 1001n }
```

### Giving a customer an address

```ts
import { allocateRoutingId, muxedContractStrategy } from "@centrava/stellar";

const { value: row } = await allocateRoutingId(async (routingId) => {
  const encoded = muxedContractStrategy.encode(destination, routingId); // W… + fields
  // Your INSERT … ON CONFLICT DO NOTHING RETURNING *: undefined when the ID was already used.
  const inserted = await insertDepositAddress({ ...encoded, customerId });
  return inserted === undefined ? { taken: true } : { taken: false, value: inserted };
});
```

## Publishing (not yet)

The published package is built separately from the monorepo build (ADR-0018): ESM only, Node
22.12+, one dependency (`@stellar/stellar-sdk`), the private `@centrava/core` parts it uses bundled
in, and its own README (`README.npm.md`). CI runs `pnpm pack:publish` on every push.

Publishing is a manual step for the founder, not done by CI or agents: run `pnpm pack:publish`
(it checks that the tarball carries the Apache-2.0 licence and `LICENSE` and is not marked
private), then `npm publish` from `packages/stellar/publish/` (with npm provenance from CI).

## Scripts

| Command | What it does |
|---|---|
| `pnpm build` | compiles `src/` to `dist/` (ESM + type declarations) |
| `pnpm typecheck` | type-checks sources and tests |
| `pnpm test` | runs unit tests with Vitest |
| `pnpm pack:publish` | builds the publishable package with tsdown into `publish/`, packs it and checks the tarball (expected files only, no private dependencies, npm install into an empty project, smoke test, strict type check). Publishes nothing |
| `pnpm test:chain` | chain integration test against the local network (`test/integration/`; from the root, `pnpm test:chain` also builds the vault) |
