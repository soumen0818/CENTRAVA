# P0 Report: Protocol Proof on Stellar Testnet

> **Status:** Complete · **Date:** 2026-12-16 · **Network:** Stellar Testnet (Protocol 30)
> **Recommendation:** ✅ **GO** for Phase 1 (founder confirms)
> **Evidence:** [`spikes/p0-protocol-proof/`](../../spikes/p0-protocol-proof/): scripts, the vault
> and fake-token contracts, and raw RPC responses in `fixtures/`.
> **Plan:** [`implementation-plan.md` § P0](../plan/implementation-plan.md#p0--protocol-proof-and-decisions-go--no-go)

## 1. Summary

Every P0 claim was proven on testnet with real transactions. No **no-go trigger** fired:
- Routing IDs decode reliably, including the 63-bit maximum.
- Event shapes match CAP-84 and CAP-67.
- The SDK's encoding and decoding agree with on-chain events.

The P0 work also found some library behaviour that differs from what the docs assumed:
- the shape of the SDK 17 XDR API;
- two SDK balance-helper quirks;
- OpenZeppelin crates are not yet compatible with soroban-sdk 30.

None of these changes the architecture. The affected docs are updated in the same change (§6).

## 2. Results by task

| Task | Result | Evidence (fixtures) |
|---|---|---|
| P0-T01 decisions | ✅ D1 non-custodial, D2 W first then M + memo, D4 Better Auth accepted; D3 license deferred until before the repo goes public | ADRs 0003, 0004, 0009, 0013 |
| P0-T02 repository | ✅ local git repo, `.gitignore`, first commit. ⏳ Creating the private GitHub repo awaits founder approval | `git log` |
| P0-T03 setup | ✅ 4 funded testnet identities; keys stay in the stellar-cli config dir, outside the repo | `pnpm spike:setup` |
| P0-T04 SAC IDs | ✅ `Asset#contractId(passphrase)` equals the deployed SAC for CTEST; native SAC exists at the derived ID. Both are `contractExecutableStellarAsset` | `p0-t04-sac-ids.json` |
| P0-T05 vault | ✅ minimal vault (soroban-sdk 30.0.0, 4 unit tests) deployed by the **admin (business) key**: `CBUXN53F…FJ23S` | `contracts/vault`, `state.json` |
| P0-T06 W transfers | ✅ 5 SAC transfers to W addresses: IDs `1001`, `1002`, random 63-bit `7771594734869694469`, `2^63−1`, plus native XLM to `1001` | `p0-t06-w-transfers.json` |
| P0-T07 attribution | ✅ **5/5 attributed** to the correct ID, token and amount with a topic-only filter (no `contractIds`) | `p0-t07-*.json` |
| P0-T08 memo / M | ✅ **7/7**: memo ID / text / hash / return, M address, M address + memo, no memo | `p0-t08-*.json` |
| P0-T09 mint / outflow / failure | ✅ issuer→W emits `mint` with `to_muxed_id`; vault withdraw emits an outbound `transfer`; failed classic and Soroban transactions emit **no** token events | `p0-t09-*.json` |
| P0-T10 fake token | ✅ a forged event identical to a real SAC transfer (topics, SEP-11 string, `to_muxed_id`) **is returned by our filter** and **rejected** by the derived-SAC allow-list; all 8 real events accepted | `p0-t10-fake-token.json` |
| P0-T11 timing | ✅ 1,000 ledgers: close interval **5,000 ms** (p99 5,001 ms); RPC retention **120,960 ledgers = 7.0 days** | `p0-t11-t12-network.json` |
| P0-T12 TTL | ✅ measured TTLs; auto-restore confirmed in docs (CAP-66, Protocol 23); guidance in §5 | `p0-t11-t12-network.json` |

**Manual reconciliation check (preview of R1).** The vault's on-chain CTEST balance is
103,007,000,002. That equals every inflow (1,000,000,000 + 2,500,000,001 + 1 + 99,999,999,999 +
7,000,000 mint + 1) minus the 500,000,000 withdrawal. The vault's event history alone explains
its balance exactly.

## 3. Answers to open questions

| # | Question | Answer (observed) |
|---|---|---|
| O1 | Filter without `contractIds`? Max topic arrays? | Matches events from **any** contract, which is why the allow-list is mandatory. Limits (server error text): **5 filters/request**, **5 topic arrays/filter**, **≤4 segments** per topic array, **limit ≤10,000**. Our 5-array destination filter (in, out, mint, burn, clawback) fits exactly. |
| O2 | 4th topic on muxed SAC transfers? | **Yes.** `transfer` has 4 topics: `["transfer", from, to, sep11]`. `mint` has 3: `["mint", to, sep11]`. SEP-11 string is `CODE:ISSUER` or `native`. The `to` topic is always the **base** address (`C…`/`G…`), never `W…`/`M…`. |
| O3 | Event ID format | `<19-digit TOID>-<10-digit event index>`, e.g. `0026918213606494208-0000000000`. TOID = `ledger << 32 \| txOrder << 12 \| opIndex`; decoded ledger matched in 5/5 cases. Parse with `BigInt`, never `number`. |
| O4 | Events for failed transactions? | **No token events** for failed classic payments (`op_underfunded`) or failed Soroban transfers. `getTransaction` reports `FAILED`. |
| O5 | Finality and close time | Measured 5.000 s. The SCP page states the safety property: "no two nodes ever agree on different values". It does not use the words "finality" or "reorg". **Still open:** find an explicit official finality statement before public claims (see V9). |
| O6 | TTL / archival | Persistent and instance entries are **archived** (not deleted) at TTL 0 and **auto-restored** by `InvokeHostFunction` if listed in the restore footprint (CAP-66, Protocol 23; simulation fills it). Temporary entries are deleted. Anyone can extend TTL with `ExtendFootprintTTLOp`. |
| O7 | OpenZeppelin Stellar Contracts | Crates `stellar-access`, `stellar-contract-utils`, `stellar-tokens`, `stellar-macros` **0.8.0** (2026-10-20) require `soroban-sdk ^28`, so they are **not compatible with 30.0.0** yet. See §4 D-P3. |
| O8 | `Asset#contractId` | `contractId(networkPassphrase: string): string` exists in SDK 17.5.0 and matches on-chain. |
| O9 | Wasm target | `wasm32v1-none` (what `stellar contract build` 30.0.1 uses). Rust 1.100.1 stable. |

## 4. Surprises and decisions they need

| # | Finding | Impact | Proposed handling |
|---|---|---|---|
| S1 | **SDK 17 XDR is property-based**: `entry.balance` (a `bigint`), not `entry.balance()`. Unions are classes with a string `.type` (e.g. `scvU64`, `scAddressTypeMuxedContract`). 64-bit and 128-bit fields are `bigint`. | Decoder and all XDR code; older blog and Stack Overflow examples are wrong for 17.x | Already reflected in `stellar-integration.md` §5.4. Decoder switches on `.type`, with exhaustive `never` checks. |
| S2 | `rpc.Server#getAssetBalance(G…, Asset.native())` throws "Trustline for XLM:undefined" | Do not use it for XLM on G accounts | Read `getAccountEntry().balance`; consider an upstream issue (ask founder before contacting third parties) |
| S3 | `getSACBalance` accepts only contract holders (`C…`) | Reconciliation helper | `C…` → `getSACBalance` or SAC `balance` via simulation; `G…` → `getTrustline().balance` or `getAccountEntry` |
| S4 | `MEMO_HASH` and `MEMO_RETURN` both arrive as `bytes` | The event cannot tell them apart | Treat both as "hash memo" routing; store raw bytes; only `MEMO_ID` / M-id are supported routing keys in Beta (ADR-0004) |
| S5 | soroban-sdk 30: `token::Client` deprecated → `token::TokenClient`; `env.events().publish` deprecated → `#[contractevent]` | Vault template code | Updated in `vault-contract.md` |
| S6 | OpenZeppelin crates not yet on soroban-sdk 30 (O7) | P3 vault template | **D-P3** (decide at P3): (a) wait for an OZ release on sdk 30, (b) hand-write minimal role/pause logic with the same test suite. Recommendation: (b) if no compatible OZ release exists when P3 starts. Pinning sdk 28 is not recommended. |
| S7 | New `queryEvents` RPC method (archival RPC only, **beta**) in SDK 17.5 | Possible future answer to the 7-day retention limit | Note for Beta `ChainSource` options; do not depend on a beta method in MVP |
| S8 | The SAC *instance* (not our vault) had ~7 days TTL left on testnet | If archived, simulation-driven auto-restore handles it at extra fee | Monitor TTLs of vault instance, Wasm code, and SAC instances; alert before expiry. Anyone, including Centrava (non-custodially, paying fees only), can extend them. |
| S9 | Node 26 does not bundle Corepack, and Corepack 0.34 cannot run pnpm 12's native binary layout | Developer setup | `local-development.md` now installs pnpm via `npm i -g pnpm@12.29.0` (or pnpm's standalone installer) |

## 5. State archival guidance (for the vault template)

- The vault extends its **instance** TTL on constructor and every `withdraw`: it extends to
  518,400 ledgers (~30 days) when fewer than 120,960 (~7 days) remain. Measured: instance, Wasm
  code and CTEST balance entry all had ~30 days left.
- Receiving tokens does **not** call vault code, so a vault that only receives does not extend
  its own TTL. Centrava will show TTLs per destination and alert when below a threshold. The
  business, or anyone, can extend it with `stellar contract extend` / `ExtendFootprintTTLOp`.
- Even if archived, entries are restored automatically by the next simulated transaction that
  touches them (CAP-66), at extra fee. Nothing is lost.

## 6. Doc updates in this change

- `stellar-integration.md`: §1 facts table (all "verify in P0" closed), §5.2 limits, §5.4 SDK 17
  decoding notes (new), §7 balance helpers, §10 status.
- `vault-contract.md`: soroban-sdk 30 APIs, OpenZeppelin status, TTL guidance.
- `tech-stack.md`: OpenZeppelin row, Wasm target.
- `local-development.md`: pnpm installation on Node 26.
- `verification-log.md`: V9 updated, V14–V24 added, O1–O9 closed.
- `concepts-explained.md`: finality wording corrected; TTL section expanded.
- `implementation-plan.md`: P0 task status.

## 7. Carry-over to later phases

- **P1:** copy `spikes/p0-protocol-proof/fixtures/*getEvents-raw.json` into
  `packages/stellar/test/fixtures/` as the first decoder fixture set (plan §10 item 8).
- **P2/P4:** decoder must handle `mint` (3 topics) and map data with optional `to_muxed_id`
  (`u64` / `string` / `bytes`); unknown `to_muxed_id` types become exceptions, never guesses.
- **P3:** decision D-P3 (S6); TTL monitoring.
- **Open:** explicit official finality statement (O5); GitHub private repository creation
  (needs founder approval).

## 8. How to reproduce

```bash
cd spikes/p0-protocol-proof
pnpm install
pnpm spike:all     # every step in order; each step is idempotent / resumable (never re-sends)
```

Individual steps: `spike:setup`, `spike:asset`, `spike:vault`, `spike:w-transfers`,
`spike:w-events`, `spike:classic-memo`, `spike:mint-withdraw-failure`, `spike:fake-token`,
`spike:network`. Contract tests: `cd contracts && cargo test`.

A testnet reset erases these accounts and contracts. The fixtures remain the permanent record.
