# Stellar Integration

> **Status:** Proposed. All former **(verify in P0)** items were proven on testnet on 2026-12-16
> ([`p0-report.md`](../research/p0-report.md)); fixtures in `spikes/p0-protocol-proof/fixtures/`.
> **Verified sources and dates:** [`../research/verification-log.md`](../research/verification-log.md)

## 1. Protocol facts we rely on

| Fact | Source | Verified |
|---|---|---|
| CAP-84 muxed contract addresses (`W…`) are implemented in Protocol 30 | CAP-0084 preamble | 2026-12-15 |
| Protocol 30 live: Testnet 2026-11-03, Mainnet 2026-11-23 | SDF Bell upgrade guide | 2026-12-15 |
| Only SAC `transfer(to: MuxedAddress)` can target `W…`; classic ops cannot | CAP-0084 §Events | 2026-12-15 |
| Transfer event: `topics: ["transfer", from, to(base C…/G…), …]`, `data: { amount: i128, to_muxed_id: u64 }` when muxed; `data: i128` when not muxed | CAP-0084, CAP-0067 | 2026-12-15 |
| Classic payments emit the same events (CAP-67); memo → `to_muxed_id` (`MEMO_ID`→u64, `MEMO_TEXT`→string, hash/return→bytes); M-id wins over memo | CAP-0067 | 2026-12-15 |
| Issuer as sender emits `mint` (topics `["mint", to, …]`) instead of `transfer` | CAP-0067, CAP-0084 | 2026-12-15 |
| Muxed addresses are rejected as contract storage keys and by functions typed `Address` | CAP-0084 | 2026-12-15 |
| `getEvents`: ≤5 filters/request, ≤5 contract IDs/request, 1–4 topic segments + `*` / trailing `**`, limit 1–10,000, ascending by id (ledger, tx, op, event) | Stellar docs: getEvents | 2026-12-15 |
| RPC retention default 120,960 ledgers (~7 days), operator-configurable; `getHealth` reports window | Stellar docs: RPC | 2026-12-15 |
| SDF public RPC exists for Testnet (`https://soroban-testnet.stellar.org`); none listed for Mainnet | Stellar docs: providers | 2026-12-15 |
| SAC events carry the SEP-11 asset string (`CODE:ISSUER` or `native`) as the last topic: `transfer` has 4 topics, `mint` has 3 (`["mint", to, sep11]`); the `to` topic is always the **base** address | CAP-0067; P0-T07/T09 | 2026-12-16 ✅ observed |
| No token events are emitted for failed transactions (classic or Soroban) | P0-T09 | 2026-12-16 ✅ observed |
| Omitting `contractIds` matches events from **any** contract (so the allow-list is mandatory) | P0-T07/T10 | 2026-12-16 ✅ observed |
| RPC limits enforced: 5 filters/request, 5 topic arrays/filter, ≤4 segments, limit ≤10,000 | P0-T07 probes | 2026-12-16 ✅ observed |
| Event `id` = `<19-digit TOID>-<10-digit event index>`; TOID = `ledger<<32 \| txOrder<<12 \| opIndex` | P0-T07 | 2026-12-16 ✅ observed |
| `MEMO_HASH` and `MEMO_RETURN` both arrive as `bytes` (indistinguishable in the event) | P0-T08 | 2026-12-16 ✅ observed |
| Only `transfer` and `mint` can carry `to_muxed_id`; `burn` and `clawback` data is always `i128`. `set_authorized` data is a `bool`. Topic addresses are always non-muxed. Issuer as receiver emits `burn` | CAP-0067 (Final) | 2026-12-22 |
| `fee` events (`["fee", from]`, native SAC) carry a **negative** amount for refunds | CAP-0067 | 2026-12-22 |
| Classic events use the asset's SAC address as `contract`, **whether or not the SAC is deployed** | CAP-0067 | 2026-12-22 |
| Testnet ledger close interval 5.000 s (1,000-ledger sample, p99 5.001 s); headers carry ms close time (CAP-88) | P0-T11 | 2026-12-16 ✅ measured |
| Closed ledgers are final (no re-orgs) | SCP safety property ("no two nodes ever agree on different values") | ⚠️ explicit official "finality" wording still to cite (verification log V9) |

## 2. Networks

| Network | Passphrase | RPC (MVP) | Notes |
|---|---|---|---|
| Testnet | `Test SDF Network ; September 2015` | `https://soroban-testnet.stellar.org` | Friendbot funding; **reset periodically** (see §9) |
| Mainnet | `Public Global Stellar Network ; September 2015` | provider (decided in Phase 12) | disabled in MVP |
| Local (CI/dev) | `Standalone Network ; February 2017` | `http://localhost:8000/rpc` | `pnpm dev:infra` (quickstart, `--local --enable core,rpc`); friendbot at `/friendbot`; resets on restart (verified V25) |

Configuration per network: `network_passphrase`, `rpc_url[]` (primary + fallback), and
`retention_alert_threshold_ledgers`. The passphrase returned by `getNetwork` MUST match the
configured value at startup, or the process refuses to start.

Implemented in `@centrava/stellar` (`networkConfig`, `verifyNetwork`):

- **Every** configured RPC is asked, fallbacks included: one fallback on the wrong network would
  otherwise feed wrong-chain events after a failover.
- A passphrase mismatch, or a protocol below **30** (needed for W addresses), stops the start
  (`NetworkCheckError`). A fallback that does not answer is reported but does not stop the start;
  no RPC answering does.
- Plain `http://` is accepted only for the local network.
- Errors and logs name an RPC by its origin only (`https://host`): providers often put API keys
  in the path or query string.
- The SDK types `protocolVersion` as a string, but the RPC sends a number, so both are parsed (V39).

## 3. Addresses and routing strategies

### 3.1 Strategy interface

```ts
// packages/stellar/src/routing/strategy.ts (P3-T03)
export interface RoutingStrategy {
  readonly id: 'stellar.muxed_contract' | 'stellar.muxed_account' | 'stellar.memo_id';
  readonly stage: 'mvp' | 'beta';               // only 'mvp' strategies are offered for now
  readonly encodingVersion: number;             // bump when encoding rules change
  readonly destinationKind: 'vault_contract' | 'stellar_account';
  supportsDestination(d: RoutingDestination): boolean; // C… for W; G… for M/memo
  encode(d: RoutingDestination, routingId: bigint): EncodedDepositAddress;
  // → the deposit_addresses fields: { strategy, routingId, encodedAddress: 'W…' | 'M…' | 'G…',
  //   memoType: 'id' | null, memoValue: '<routingId>' | null, encodingVersion }
}

// The attribution key comes from the event decoder (P3-T05, §4.1): the event's `to` (a base
// address, C… or G…) plus its `routing`:
export type Routing =
  | { kind: 'u64'; value: bigint }              // W, M, or MEMO_ID
  | { kind: 'text'; value: string }             // MEMO_TEXT (clean UTF-8, no zero byte)
  | { kind: 'bytes'; hex: string }              // MEMO_HASH / MEMO_RETURN, or unclean MEMO_TEXT
  | { kind: 'none' };
```

All three strategies are implemented and tested. Only `stellar.muxed_contract` (W) has stage
`mvp`; `availableStrategies()` returns the beta ones (M, memo) only with `{ includeBeta: true }`,
which stays off until the Beta (plan P11) proves classic payments to G… accounts end to end.
`encode` output always satisfies the `deposit_addresses` CHECK constraints (tested as a property
over the whole ID range). Strategies are frozen objects without `this`, so their methods can be
passed around safely.

Attribution is **strategy-independent**: look up `(destination by baseAddress, routing u64)` in
`deposit_addresses`. This works because CAP-67 and CAP-84 normalise all routing methods into
`to_muxed_id`. Strategies differ only in encoding (what we show the payer) and in destination
type.

### 3.2 Verified SDK API (`@stellar/stellar-sdk@17.5.0`, minimum 17.4.0)

```ts
import { encodeMuxedContractAddress, extractBaseAddress, StrKey, Address } from '@stellar/stellar-sdk';

const w = encodeMuxedContractAddress(vaultContractId /* 'C…' */, routingId.toString());
StrKey.isValidMuxedContract(w);         // true
extractBaseAddress(w);                  // 'C…'
const raw = StrKey.decodeMuxedContract(w); // 40 bytes: contractId(32) || id(8, big-endian)
new Address(w).type;                    // 'muxedContract'
```

Rules:
- **Never** pass routing IDs as JS `number`. Always `bigint` internally and decimal `string` at
  SDK boundaries.
- Encoding is wrapped in `packages/stellar/src/strkey/muxed-address.ts` (P3-T02). Application
  code uses only these wrappers, never the SDK functions above directly:

  | Wrapper | Does |
  |---|---|
  | `encodeMuxedContract(C…, id)` / `decodeMuxedContract(W…)` | W addresses |
  | `encodeMuxedAccount(G…, id)` / `decodeMuxedAccount(M…)` | M addresses |
  | `parseAddress(a)` → `{ kind, base, id }`, `baseAddress(a)`, `addressKind(a)` | any of G, M, C, W |
  | `parseU64(text)`, `assertU64(id)` | IDs as canonical decimal strings ↔ `bigint` |

  On top of the SDK they add: IDs must be `bigint` (a `number` is refused at runtime too);
  each argument must be exactly the expected kind (a G… where a C… is needed is `wrong_kind`);
  every encode is decoded again and compared before it is returned; `baseAddress` is cross-checked
  against the SDK's `extractBaseAddress`. Input is strict: no trimming and no case folding.
  Refusals are `DomainError("validation_failed")` with `details.reason`
  (`malformed | wrong_kind | id_not_bigint | id_out_of_range`) and **never repeat the input**:
  a secret seed (S…) pasted into an address field must not reach logs. For the same reason the
  SDK's own error is not kept as `cause`, because some SDK messages include the input (V40).
- The unit tests use **golden fixtures** (`packages/stellar/test/fixtures/muxed-addresses.ts`):
  frozen `(base, id) → address` pairs for W and M, including IDs `0`, `1`, `1001`, `2^53+1`,
  `2^63−1` and `2^64−1`, checked in both directions. Each fixture names its source: the official
  SEP-23 test cases, addresses that received real testnet payments in P0, or SDK output that
  agrees with both. All SEP-23 invalid cases (checksum, version byte, length, padding, trailing
  bits) are rejected. Property tests check round trips for random keys and IDs, and that any
  single-character typo is rejected. If an SDK upgrade changes behaviour, these tests fail.
- Allocation range is `[1, 2^63−1]`, chosen with crypto-secure randomness. ID `0` is reserved and
  never allocated. Collisions are retried; a unique index on `(destination_id, routing_id)` is the
  final guard. Implemented in `packages/stellar/src/routing/routing-id.ts` (P3-T03):
  - `randomRoutingId()` reads 8 bytes from Web Crypto `getRandomValues`, clears the top bit
    (exactly uniform over `[0, 2^63−1]`, no modulo bias) and draws again on `0`. A source that
    returns zero 8 times in a row is treated as broken (`invariant_violation`).
  - `allocateRoutingId(attempt)` calls `attempt(id)` (normally an `INSERT … ON CONFLICT DO
    NOTHING`) with fresh IDs until one is not `taken`; after 5 attempts it throws
    `DomainError("conflict")`. Errors from `attempt` are passed on, never retried as collisions.
  - `assertRoutingId` is for IDs we store or encode. IDs read from events are never checked
    against this range: any other u64 simply matches no customer (an unmatched deposit).
  - Tests: 100,000 real draws are checked for range, no repeats, per-bit balance and a
    chi-square over 64 buckets (each threshold fails a correct generator about once in a million
    runs), plus scripted-byte tests for 0, 2^63 and 2^63−1.

### 3.3 Display rules (also in design-system)

Show `W…`/`M…` addresses in full in copy areas, with a copy button. Truncate in tables as
`WABC…XYZ1` with a tooltip. Always show the strategy label next to the address ("Muxed contract
address · Soroban"), because many wallets do not yet support W addresses. For memo strategy,
show **both** fields, with a warning that the memo is required.

## 4. Events we consume

| Event | Topics (expected) | Data | Meaning for a watched destination `D` |
|---|---|---|---|
| `transfer` | `["transfer", from, to, sep11?]` | `i128` or `{amount, to_muxed_id}` | `to == D` → **inbound**; `from == D` → **outbound** |
| `mint` | `["mint", to, sep11?]` | `i128` or `{amount, to_muxed_id}` | `to == D` → inbound (issuer is the sender) |
| `burn` | `["burn", from, sep11?]` | `i128` | `from == D` → outbound (sent to the issuer) |
| `clawback` | `["clawback", from, sep11?]` | `i128` | `from == D` → outbound (issuer clawback) → exception (high severity) |
| `fee` | `["fee", from]` | `i128` | ignored, except for G-account destinations later (fees reduce the XLM balance) → Beta |

`transfer` where both `from` and `to` are watched destinations is recorded once, as an internal
transfer, with both legs in one journal entry.

### 4.1 Decoder contract

```ts
// packages/stellar/src/events/ (P3-T05): decoded-event.ts, decoder-v1.ts, decode-event.ts
export interface DecodedTokenEvent {
  decoderVersion: number;
  kind: 'transfer' | 'mint' | 'burn' | 'clawback';
  eventId: string;            // RPC event id `<19-digit TOID>-<10-digit index>`
  ledger: number;             // checked against the TOID in the event id
  ledgerClosedAt: string;     // normalised ISO-8601 UTC with milliseconds
  txHash: string;
  operationIndex: number;
  eventIndex: number;         // from the event id suffix
  contractId: string;         // the emitting contract C… (not trusted: §4.2)
  from: string | null;        // base address; null for mint
  to: string | null;          // base address; null for burn / clawback
  amount: bigint;             // i128, always ≥ 1
  routing: Routing;           // always { kind: 'none' } for burn / clawback
  sep11Asset: string | null;  // last topic on SAC events; null on plain SEP-41 tokens
}

// Input: the stored chain_events row (topics and value as base64 XDR), or an RPC raw event via
// rawChainEventFromRpc(). Never throws for any event content.
export function decodeEvent(raw: RawChainEvent, version = CURRENT_DECODER_VERSION): DecodeResult;
// { status: 'ok', event } | { status: 'skip', reason } | { status: 'error', reason, detail }
```

Decoder v1 accepts exactly the CAP-67 shapes in §4: `transfer` with 3 or 4 topics, `mint`, `burn`
and `clawback` with 2 or 3 (the asset topic is present on SAC events only). Outcomes:

| Status | Reasons | Processor does |
|---|---|---|
| `ok` | | validates (allow-list, destination) and records the movement |
| `skip` | `not_contract_event`, `not_token_event`, `other_event` (fee, approve, set_authorized, …), `zero_amount` | marks the event `ignored` |
| `error` | `invalid_envelope`, `invalid_xdr`, `unexpected_topics`, `unexpected_data`, `negative_amount`, `unexpected_routing`, `decoder_failure` | marks it `failed` and raises a `decode_error` exception; the stream continues |

Strict on purpose: a muxed address in a topic, a pre-CAP-67 4-topic `mint`, an extra topic, an
unknown or repeated data-map key, or a `to_muxed_id` that is not u64, string or bytes is an error,
never a guess. Tests: all 16 distinct P0 testnet events decode to what the P0 spike decoder
recorded (plus a committed snapshot of the full output), synthetic CAP-67 events cover burn,
clawback, fee and SEP-41 tokens, and property tests feed random and corrupted input to show it
never throws.

- Pure function, versioned (`decoderVersion`), and tested against **recorded raw fixtures** for
  each case (W, M, memo-id, memo-text, memo-hash, mint, burn, clawback, non-muxed, malformed).
- PostgreSQL text cannot hold a zero byte or invalid UTF-8, and a sender controls the memo. A
  `MEMO_TEXT` that is not clean UTF-8 is therefore returned as `bytes`, so the deposit is still
  recorded as unmatched instead of failing to save.
- Unknown shapes return `error` and are kept as raw evidence with `decode_status = 'failed'`.
  Exception: never crash the stream on one bad event.
- Old decoder versions stay in the codebase so historical events re-decode identically (spec §5.5).
  `decodeEvent(raw, version)` dispatches by version; a released version's behaviour is never
  edited.
- The TOID's operation part counts from 0 and equals `operationIndex` (confirmed with a
  three-operation transaction on the local network, V46; O14 closed). `RpcEventSource` rejects an
  event whose `operationIndex` does not match its ID; decoder v1 checks only the ledger part and is
  left unchanged (released versions are never edited).

### 4.2 Security rule: only trust allow-listed contracts

**Any contract can emit an event that *looks like* a transfer to our vault.** A malicious
token can emit `["transfer", attacker, VAULT]` with `to_muxed_id = victim_customer` and a huge
amount, without moving any real value.

Therefore:
1. An event is a deposit candidate only if its `contractId` is in the destination's **asset
   allow-list**.
2. For classic assets, the allow-listed contract ID MUST equal the **deterministic SAC ID**
   derived from `(asset code, issuer, network passphrase)` (`Asset#contractId(passphrase)` in the
   SDK, confirmed in P0 and V41). We never trust a contract ID typed in by a user without deriving
   it. Implemented in `packages/stellar/src/assets/stellar-asset-contract.ts` (P3-T04):
   - `deriveSacContractId(asset, passphrase)`: pure, no network call. Native XLM is only ever
     built with `Asset.native()`; a credit asset always keeps its issuer, because the SDK turns
     code `"xlm"` without an issuer into native XLM.
   - `verifySacContractId(asset, contractId, passphrase)` → `ok(contractId)` or
     `err({ reason: "contract_id_mismatch", expectedContractId })`. Only a match may be stored as
     `assets.verified = true`. This also rejects the right asset's SAC from another network.
   - `contractExecutableKind(rpc, contractId)` → `stellar_asset | wasm | external_ref |
     not_found`, read with `getLedgerEntries`. It refuses an answer about a different contract.
     A SAC ID can be derived before anyone deploys the SAC (`not_found`); payments to it fail
     until someone deploys it, and anyone can.
   - `parseSep11Asset` / `sep11String` for the SEP-11 asset string (`native` or `CODE:ISSUER`)
     that SAC events carry as their last topic. Asset codes are case-sensitive.
   - `isNativeLookalike(asset)`: a credit asset whose code reads as "XLM". Anyone can issue one;
     it has its own SAC and is not XLM. The catalogue refuses these (enforced when assets can be
     added, P5).
   - Tests: golden IDs for XLM and CTEST on testnet (deployed in P0), on local (deployed with
     stellar-cli and checked on-chain) and derived values for mainnet, all also matched by an
     independent re-implementation of the hash from the XDR definitions.
3. Events from other contracts that target a destination are recorded and raise an
   `unsupported_asset` exception (severity depends on whether real value could be involved).
   They never produce a credit.
4. Reconciliation (on-chain `balance()` of the real SAC) is the backstop that catches anything
   that slipped through.

## 5. Ingestion source

### 5.1 `ChainSource` abstraction

```ts
// packages/stellar/src/chain/rpc-event-source.ts (P3-T06)
export interface ChainSource {
  readonly network: string;                     // 'stellar:testnet'
  health(): Promise<{ latestLedger: number; oldestLedger: number; rpc: string }>;
  fetchEvents(request: { filters: EventFilter[]; limit: number } &
    ({ startLedger: number } | { cursor: string })): Promise<EventPage>;
}
export interface EventPage {
  events: RawChainEvent[];      // stored form: topics and value as received (base64 XDR)
  cursor: string;               // store with the events (TX1) and continue from it
  nextLedger: number;           // first ledger whose events may still be missing
  latestLedger: number; oldestLedger: number;
  caughtUp: boolean;            // nextLedger > latestLedger
  duplicatesDropped: number;    // events the RPC sent again (dropped, for metrics)
  rpc: string;                  // origin that answered
}
```

- **MVP:** `RpcEventSource`, using the SDK's raw `_getEvents` so events are stored exactly as
  the RPC sent them. Every answer is checked before the indexer sees it: shape, chain order,
  events within the returned cursor, and a cursor that never moves backwards (that would mean a
  reset or a broken node). Events at or before the request cursor, or repeated, are dropped and
  counted, never delivered twice. Errors are `ChainSourceError` with a `kind`:

  | Kind | Cause | Retried |
  |---|---|---|
  | `retention_gap` | the ledgers we need are older than the RPC keeps (`-32600` range error, requested < oldest) | **no**: halt the stream, never skip |
  | `ahead_of_node` | the RPC has not reached our ledger (range error, requested > latest) | yes (next RPC) |
  | `unavailable` | timeout, connection failure, HTTP 408/425/429/5xx (Retry-After honoured, ≤ 30 s), JSON-RPC server errors | yes |
  | `invalid_response` | an answer that breaks the RPC contract | yes (next RPC) |
  | `invalid_request` | `-32602`/`-32600` refusals, or a request that breaks the limits before sending | no: a bug |
  | `rejected` | HTTP 401/403/404 | no: fix the configuration |
  | `simulation_failed` | balance reads only (§7): the contract ran and refused; `details.hostError` has the code | no |

  Retries use exponential backoff with full jitter (250 ms base, 30 s cap, 5 tries) and rotate
  through the primary and fallback RPC URLs. Errors name an RPC by origin only; the SDK's HTTP
  error (which holds the full URL) is never kept.
- **Tests:** `@centrava/stellar/testing` exports `FakeChain`, an in-memory RPC that follows the
  observed stellar-rpc rules (V43), and `FakeChainSource` (the real `RpcEventSource` on top of
  it). Scenarios: long histories, full pages, retention gap, testnet reset, timeouts and HTTP
  errors, latency, a lagging node, repeated events, hidden events. The same suite runs through the
  real SDK over HTTP against a JSON-RPC server backed by `FakeChain`, and recorded testnet
  answers from P0 are replayed.
- **Beta/scale:** `LedgerMetaSource`, which reads full ledger metadata (`getLedgers` from an
  archive-capable RPC, or Galexie data lake files) and extracts events itself. It has no filter
  limits and supports backfill of any range.

### 5.2 Filter strategy (MVP)

Each watched destination `D` needs:
- `{ type: 'contract', topics: [['transfer', '*', D, '**'], ['transfer', D, '*', '**'], ['mint', D, '**'], ['burn', D, '**'], ['clawback', D, '**']] }`
  with **no `contractIds`**, so that events from non-allow-listed contracts are also seen
  (§4.2.3). P0 confirmed both: omitted `contractIds` matches every contract, and the limit is
  **5 topic arrays per filter**, so this 5-array destination filter fits exactly. One filter =
  one destination, so one request covers up to 5 destinations.

With ≤5 filters per request, the indexer batches destinations into groups and issues one
`getEvents` call per group per poll, each with its own cursor. When the number of destinations
makes this impractical (decision point: more than about 50 destinations per network), switch to
`LedgerMetaSource`. Event IDs are globally unique, so both sources produce the same `chain_events`
rows.

> Alternative considered: filter by `contractIds` = allow-listed SACs (≤5) with topic
> `['transfer', '**']`, then match destinations in memory. Rejected for MVP because it cannot
> see unsupported assets sent to a vault, and it is capped at 5 assets.

### 5.3 Polling

- **The RPC scans at most 10,000 ledgers per request** (local quickstart and SDF testnet, V43).
  A page with fewer events than the limit therefore does **not** mean the stream is caught up.
  Fetch again at once while `!page.caughtUp` or the page was full; poll every 2 s only when
  caught up.
- Page size: 1,000 (tune after measurement).
- The cursor is the RPC `cursor` string. It is either the last event's ID (full page) or an
  end-of-ledger marker `(L << 32 | 0xFFFFFFFF)-4294967295`; `parseCursor` turns either into
  `nextLedger`, the first ledger whose events may still be missing. Cursors are event-ID based,
  so they are valid on every RPC of the same network.
- Gap detection: before each poll, compare the cursor's `nextLedger` with
  `health().oldestLedger`. If `nextLedger < oldestLedger`, the stream status becomes
  `halted_gap` and a critical exception is raised (FR-IDX-5). A fetch that hits the same
  condition throws `retention_gap`.

### 5.4 Decoding with SDK 17 (P0 findings)

`@stellar/stellar-sdk` 17.x generates a **new XDR API**. Examples written for SDK ≤ 16 are wrong:

| Old style (≤ 16) | SDK 17 |
|---|---|
| `entry.balance()` returns `Int64` | `entry.balance` is a `bigint` property |
| `scv.switch().name === "scvU64"` | `scv.type === "scvU64"`; value in `scv.u64` (`bigint`) |
| `executable.switch()` | `executable.type === "contractExecutableStellarAsset"` |

Rules for `packages/stellar`:
- Switch on `.type` with an exhaustive `never` check. An unknown variant becomes a
  `decode_error` exception, never a guess.
- `i128` amounts: `scValToBigInt`. `u64` IDs: `.u64.toString()`. Never convert to `number`.
- Addresses: `Address.fromScVal(v).toString()`.
- Data is either `scvI128` (no routing info) or `scvMap` with keys `amount` and optional
  `to_muxed_id` (`scvU64` / `scvString` / `scvBytes`).
- Parse event IDs with a regex and `BigInt`.

Reference implementation: `spikes/p0-protocol-proof/src/lib/events.ts`.

## 6. Vault destinations (template)

See [`vault-contract.md`](vault-contract.md). Key integration points:
- A SAC balance held by a contract needs **no trustline** and no code in the receiving contract.
  The vault's code exists for **controlled outflows** (withdraw, pause, admin), not for receiving.
- Deploying the template uses the business's key via the Stellar CLI or our deploy script.
  Centrava stores only the resulting `C…` address.

## 7. Reading on-chain balances (reconciliation)

- Use SAC `balance(id: Address)` via `simulateTransaction` (read-only, no signature, no fee).
  This works for both `C…` and `G…` holders. The response includes `latestLedger`.
- Implemented (P8-T01) as `createRpcBalanceReader` in `packages/stellar`. The source account of the
  simulated transaction is a placeholder that does not exist and has no key. Checked on the local
  network (V86): the balance includes exactly the transactions up to `latestLedger`.
- A contract that never held the token reads as 0. A token that is not deployed, an account that does
  not exist or (for issued assets) has no trustline is refused by the contract: the reader throws
  `simulation_failed`. A failed read is **never** reported as 0, which would look like missing funds.
- SDK helper caveats (P0): `getSACBalance` accepts only `C…` holders. `getAssetBalance(G…,
  native)` throws in 17.5.0. For `G…` use `getTrustline().balance` (issued assets) or
  `getAccountEntry().balance` (XLM).
- Consistency: record the ledger `L` of the balance read, wait until the indexer's processed
  ledger is ≥ `L`, then compare with ledger balances computed from postings with
  `ledger_seq ≤ L`. Details in `ledger-and-reconciliation.md`.

## 8. Dependency pinning and protocol lifecycle (spec §5.5)

- Exact pins: `@stellar/stellar-sdk` `17.5.0`, `soroban-sdk` `30.0.0`, `stellar-cli` ≥ `30.0.1`.
- Renovate opens upgrade PRs. Stellar packages are **never auto-merged**. They require the full
  decoder fixture suite + local-network integration suite + testnet smoke test.
- Subscribe to: stellar-protocol CAP changes, SDF developer blog, js-stellar-sdk releases, and
  `#protocol-next` on Discord.
- Every protocol upgrade gets a checklist issue: XDR changes, new event shapes, new address
  types, deprecated fields.

## 9. Testnet resets

Testnet is periodically reset to genesis. All contracts, accounts and balances disappear, and
ledger sequence numbers restart.

- Detection: `latestLedger` < our stored cursor ledger, or the RPC's `oldestLedger` jumps
  backwards → the stream becomes `halted_reset`. Implemented (P4-T03,
  indexer-and-processing §7.1): the network more than 100 ledgers behind the cursor, or, on every
  worker start, the stream's newest stored event no longer on chain with the same transaction hash
  (a reset whose new chain grew past the cursor while the indexer was down). `oldestLedger` moving
  backwards is not used on its own: RPC nodes with different retention would trip it on failover.
- Response (runbook): an operator confirms → Centrava archives that environment's testnet
  destinations, deposits and ledger state under a `testnet_epoch` number, notifies affected orgs,
  and starts a fresh epoch. Ledger history is kept, never deleted, and the UI marks it as a
  previous testnet epoch.
- The schema includes `network_epoch` on chain-derived rows from day one, so this is cheap
  later.

## 10. Phase 0 protocol proof (go/no-go)

> ✅ **Done 2026-12-16; all items proven.** Results: [`p0-report.md`](../research/p0-report.md).

Before building the platform, scripts in `spikes/p0-protocol-proof/` (TypeScript + Stellar CLI)
MUST demonstrate on **testnet**:

1. Deploy a minimal vault contract; derive SAC IDs for native XLM and a test asset we issue.
2. Encode W addresses for routing IDs `1001` and `1002`, and a random 63-bit ID.
3. Send SAC `transfer`s to each W address; fetch with `getEvents`; decode `to_muxed_id`;
   attribute each to the correct ID.
4. Send a classic payment to a `G…` account with `MEMO_ID`, and one to an `M…` address; confirm
   the CAP-67 event shape (for Beta).
5. Send from the issuer (expect `mint`); send out of the vault (expect outbound `transfer`).
6. Emit a fake "transfer" event from a custom contract to prove the §4.2 attack is filtered.
7. Answer every **(verify in P0)** item in this document.
8. Save all raw responses as fixtures in `packages/stellar/test/fixtures/` (committed), and
   update the verification log.

**No-go triggers:** cannot decode a routing ID reliably; event shape differs from CAP-84 in a way
that breaks attribution; SDK encode/decode disagree with on-chain events. On no-go, stop and
reassess before writing Phase 1 code.
