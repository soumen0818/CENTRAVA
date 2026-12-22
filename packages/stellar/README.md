# @centrava/stellar

Stellar codec, routing strategies, versioned event decoders and chain sources.

| | |
|---|---|
| **Status** | Done: network configuration and startup check (P3-T01). Next: strkey codec (P3-T02) ([plan](../../docs/plan/implementation-plan.md)). |
| **May import** | core (+ @stellar/stellar-sdk) ([module boundaries](../../docs/engineering/repository-structure.md#2-module-boundaries-enforced-by-dependency-cruiser-in-ci)) |
| **Visibility** | internal (`private: true`) |

## What it provides

| Export | What it does |
|---|---|
| `networkConfig({ network, rpcUrls? })` | passphrase, network ID (`stellar:testnet`), RPC URLs (default per network; none for mainnet) |
| `verifyNetwork(config)` | startup check: every RPC must report the expected passphrase and protocol ≥ 30; throws `NetworkCheckError` with a `reason` |
| `createRpcClient(config, url)` | an SDK `rpc.Server`; plain http only for the local network |
| `rpcOrigin(url)` | the part of an RPC URL that is safe to log |

```ts
import { networkConfig, verifyNetwork } from "@centrava/stellar";

const config = networkConfig({ network: env.STELLAR_NETWORK, rpcUrls: env.STELLAR_RPC_URLS });
const { unreachable } = await verifyNetwork(config); // throws: refuse to start
if (unreachable.length > 0) logger.warn({ unreachable }, "fallback RPC not answering");
```

## Scripts

| Command | What it does |
|---|---|
| `pnpm build` | compiles `src/` to `dist/` (ESM + type declarations) |
| `pnpm typecheck` | type-checks sources and tests |
| `pnpm test` | runs unit tests with Vitest |
