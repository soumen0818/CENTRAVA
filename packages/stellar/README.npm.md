# @centrava/stellar

Building blocks for attributing Stellar deposits to customers: W… and M… address encoding
(CAP-84, SEP-23), random routing IDs, Stellar Asset Contract (SAC) verification, a CAP-67 token
event decoder and an RPC event source with retries. Part of
[Centrava](https://github.com/soumen0818/CENTRAVA), an open-source deposit attribution,
ledger and reconciliation platform.

> **Status: pre-release, testnet only.** No production, audit or compliance claims. APIs may change
> before 1.0.

- ESM only, Node.js 22.12 or newer, TypeScript declarations included
- One dependency: `@stellar/stellar-sdk` (exact version, protocol 30)
- Amounts and IDs are always `bigint`: a JavaScript `number` is refused (it silently loses digits above 2^53)

```sh
npm install @centrava/stellar
```

## Give each customer a W… address

A W… address is a vault contract (C…) plus a 64-bit routing ID. Payments to it credit the vault,
and the network reports the ID back in the token event, so you know who paid.

```ts
import { allocateRoutingId, muxedContractStrategy } from "@centrava/stellar";

const destination = { kind: "vault_contract", address: "C…" } as const;
const { value: row } = await allocateRoutingId(async (routingId) => {
  const encoded = muxedContractStrategy.encode(destination, routingId); // { encodedAddress: "W…", … }
  const saved = await insertIfFree(encoded); // your storage; undefined when the ID is taken
  return saved === undefined ? { taken: true } : { taken: false, value: saved };
});
```

Routing IDs are drawn uniformly from [1, 2^63−1] with the platform CSPRNG. Random IDs turn a typo
into an unmatched deposit instead of a credit to another customer.

## Only trust real token contracts

Any contract can emit an event that looks like "100 USDC for customer 42". Accept a token only when
its contract ID is the SAC ID you derive yourself:

```ts
import { classicAsset, deriveSacContractId, STELLAR_PASSPHRASES, verifySacContractId } from "@centrava/stellar";

const usdc = classicAsset("USDC", "G…issuer");
deriveSacContractId(usdc, STELLAR_PASSPHRASES.testnet); // "C…"
verifySacContractId(usdc, contractIdFromEvent, STELLAR_PASSPHRASES.testnet); // { ok: true } or a mismatch
```

## Read and decode deposits

```ts
import { createRpcEventSource, decodeEvent, destinationFilter, networkConfig, verifyNetwork } from "@centrava/stellar";

const config = networkConfig({ network: "testnet" });
await verifyNetwork(config); // the RPC must be on the expected network, protocol ≥ 30
const source = createRpcEventSource(config);

let page = await source.fetchEvents({ filters: [destinationFilter("C…vault")], limit: 1000, startLedger });
for (const raw of page.events) {
  const result = decodeEvent(raw); // ok | skip | error, never throws
  if (result.status === "ok") {
    const { kind, amount, routing, contractId } = result.event; // routing: { kind: "u64", value: 1001n } …
  }
}
// Keep fetching from page.cursor until page.caughtUp: the RPC scans at most 10,000 ledgers per call.
```

`fetchEvents` checks every answer (chain order, cursor never moving backwards), retries transient
failures with backoff across your RPC URLs, and throws `ChainSourceError` with `kind:
"retention_gap"` when the ledgers you need are no longer kept: never skip in that case.

## Testing

`@centrava/stellar/testing` exports `FakeChain`, an in-memory RPC with the real `getEvents` rules
(scan window, cursors, errors) and programmable gaps, resets, failures, latency and repeated
events, plus `FakeChainSource` and `fakeTransferEvent`.

## Errors

Invalid input throws `DomainError` (`code`, `details.reason`); check with `isDomainError(error)`.
Error messages never repeat the input, so a secret key pasted into an address field cannot leak.

## Links

- [Source and full documentation](https://github.com/soumen0818/CENTRAVA/tree/main/packages/stellar)
- [Stellar integration design](https://github.com/soumen0818/CENTRAVA/blob/main/docs/architecture/stellar-integration.md)
- [Security policy](https://github.com/soumen0818/CENTRAVA/blob/main/SECURITY.md)

## License

Apache-2.0. See [LICENSE](./LICENSE).
