# Verification Log

> Facts this project depends on, where they were verified, and when. Re-verify before relying on
> any entry older than one protocol upgrade or SDK major version (spec §20 maintenance note).

| # | Fact | Source | Method | Date | Result |
|---|---|---|---|---|---|
| V1 | CAP-0084 status `Implemented`, Protocol 30; `SC_ADDRESS_TYPE_MUXED_CONTRACT`; only SAC `transfer` accepts W destinations; event format `{amount, to_muxed_id: u64}`; muxed address forbidden in storage keys; strkey version byte `0xb0`, prefix `W`, 40-byte payload | https://github.com/stellar/stellar-protocol/blob/master/core/cap-0084.md | read full text (raw) | 2026-12-15 | ✅ confirmed |
| V2 | CAP-0067 (Final, Protocol 23): unified events for classic ops; memo → `to_muxed_id` mapping (ID→u64, TEXT→string, HASH/RETURN→bytes); M-id precedence over memo; SAC events include `sep0011_asset` topic | https://github.com/stellar/stellar-protocol/blob/master/core/cap-0067.md | read relevant sections | 2026-12-15 | ✅ confirmed |
| V3 | CAP-0087 ML-DSA verification host functions (44/65/87) | https://github.com/stellar/stellar-protocol/blob/master/core/cap-0087.md + SDF guide | downloaded; summary via guide | 2026-12-15 | ✅ consistent with spec §5.3 |
| V4 | Protocol 30 "Bell": Testnet vote 2026-11-03 17:00 UTC, Mainnet vote 2026-11-23 17:00 UTC, both complete; SDK upgrade mandatory (ledger header XDR changes, CAP-88 ms close time); JS SDK v17.4.0 needed for W addresses (v16.4.1 decodes P30 but no W); RPC/Horizon/Galexie v30.0.1 supersede v30.0.0; stellar-cli ≥ 30.0.1 | https://stellar.org/blog/developers/bell-protocol-30-upgrade-guide (last updated 2026-11-23) | fetched and summarised | 2026-12-15 | ✅ |
| V5 | `@stellar/stellar-sdk@17.5.0` exports `encodeMuxedContractAddress(contractId, id: string)`, `extractBaseAddress`, `StrKey.encodeMuxedContract/decodeMuxedContract/isValidMuxedContract`, `Address.muxedContract(buffer)`, `AddressType` includes `"muxedContract"`; `rpc.Api.EventFilter { type?, contractIds?, topics? }`; cursor and ledger-range modes mutually exclusive | npm tarball type declarations (`lib/esm/base/*.d.ts`, `lib/esm/rpc/api.d.ts`) | read `.d.ts` files | 2026-12-15 | ✅ |
| V6 | `getEvents`: ≤5 filters, ≤5 contract IDs per request, 1–4 topic segments, `*` and trailing `**`, limit 1–10,000 (default 100), ascending by id, response fields `transactionIndex`, `operationIndex`, `txHash`, `ledgerClosedAt`, `id` | https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getEvents | fetched | 2026-12-15 | ✅ (`inSuccessfulContractCall` not documented; omitted-`contractIds` behaviour **open → P0**) |
| V7 | RPC retention default 120,960 ledgers (~7 days), operator-configurable, exposed by `getHealth` | https://developers.stellar.org/docs/data/apis/rpc | fetched | 2026-12-15 | ✅ (some third-party pages still say 24 h, outdated) |
| V8 | SDF public RPC: Testnet `https://soroban-testnet.stellar.org`, Futurenet; **no SDF Mainnet RPC listed**; 19 mainnet providers listed | https://developers.stellar.org/docs/data/apis/rpc/providers | fetched | 2026-12-15 | ✅ |
| V9 | Ledger close time and finality statement | SCP page, operations page (developers.stellar.org) + P0-T11 measurement | fetched; measured 1,000 ledgers | 2026-12-16 | ✅ close interval 5.000 s (testnet). ⚠️ The SCP page states safety ("no two nodes ever agree on different values") but no explicit "finality"/"reorg" wording → keep open (O5) |
| V10 | Exchange practice: Kraken supports M addresses since Dec 2022; memo-based pooled deposits common (Rhino.fi docs) | Kraken support, Rhino.fi docs, SDF muxed-accounts FAQ | web search | 2026-12-15 | ✅ supports ADR-0004 |
| V11 | Library versions: Next 16.5.1, React 19.3.1, NestJS 12.7.0 (Node ≥ 20), Nest CLI depends on TS ~6.0.2, TypeScript latest 7.0.2, Tailwind 4.3.5, Drizzle 0.45.4 / kit 0.31.11, Zod 4.6.7, Better Auth 1.7.30, pg-boss 12.42.1, Vitest 5.1.2, Playwright 1.66.0, Turborepo 2.11.14, pnpm 12.29.0, TanStack Query 5.108.7 / Table 9.3.1, Fumadocs 16.20.6, standardwebhooks 1.4.2, soroban-sdk 30.0.0, Node LTS 26.15.0, Postgres images 18.x and 19 available | npm registry, crates.io, nodejs.org, Docker Hub | `npm view`, APIs | 2026-12-15 | ✅ |
| V12 | WCAG contrast of spec palette (see design-system §3) | computed (WCAG 2.x relative luminance formula) | script | 2026-12-15 | ✅ several spec tokens fail AA as text; corrected tokens defined |
| V13 | Competitive landscape: Fireblocks, Circle, Bridge (Stripe), Alchemy webhooks, BVNK, Utila, Conduit, Anchorage cover adjacent parts; no source found comparing deposit-to-customer attribution directly | vendor and comparison pages (vendor-authored, treat as marketing) | web search | 2026-12-15 | ℹ️ supports "do not claim uniqueness"; deeper competitive brief in Track D |
| V14 | Testnet runs Protocol 30; all sampled ledger headers use `stellarValueSignedMs` (CAP-88 ms close time) | `getNetwork`, `getLedgers` | P0-T03/T11 scripts | 2026-12-16 | ✅ |
| V15 | `Asset#contractId(passphrase)` equals on-chain SAC IDs (CTEST, native) | testnet | P0-T04 | 2026-12-16 | ✅ |
| V16 | W transfers attributed 5/5 (incl. random 63-bit and 2^63−1) via topic filter without `contractIds`; `to` topic is base `C…`; ID in `to_muxed_id` (`u64`) | testnet `getEvents` | P0-T06/T07, fixtures | 2026-12-16 | ✅ |
| V17 | `getEvents` limits enforced by SDF testnet RPC: 5 filters, 5 topic arrays/filter, ≤4 segments, limit ≤10,000 | server error messages | P0-T07 probes | 2026-12-16 | ✅ |
| V18 | Event ID = `<19-digit TOID>-<10-digit index>`; TOID ledger bits match `ledger` | testnet | P0-T07 | 2026-12-16 | ✅ |
| V19 | CAP-67 memo mapping observed: ID→u64, TEXT→string, HASH→bytes, RETURN→bytes, M-id→u64, M-id beats memo, no memo → `i128` data | testnet | P0-T08 (7/7) | 2026-12-16 | ✅ |
| V20 | Issuer→W emits `mint` (3 topics) with `to_muxed_id`; vault withdraw emits outbound `transfer`; failed txs emit no token events | testnet | P0-T09 | 2026-12-16 | ✅ |
| V21 | Forged SAC-shaped event from a custom contract is returned by the topic filter and differs only by emitter contract ID | testnet | P0-T10 | 2026-12-16 | ✅ allow-list required and sufficient |
| V22 | State archival: persistent/instance archived at TTL 0, auto-restored by `InvokeHostFunction` when in the restore footprint (CAP-66, Final, Protocol 23); temporary entries deleted; anyone can `ExtendFootprintTTLOp` | https://developers.stellar.org/docs/learn/fundamentals/contract-development/storage/state-archival, https://github.com/stellar/stellar-protocol/blob/master/core/cap-0066.md | fetched + TTLs measured (P0-T12) | 2026-12-16 | ✅ |
| V23 | SDK 17.5.0 behaviour: property-based XDR (`bigint` fields, `.type` unions); `getAssetBalance(G, native)` throws; `getSACBalance` only `C…`; `queryEvents` (archival RPC, beta) exists | installed package `.d.ts` + runtime | P0 scripts | 2026-12-16 | ✅ (see p0-report S1–S3, S7) |
| V24 | soroban-sdk 30.0.0: `transfer(to: MuxedAddress)`; `token::Client` deprecated → `TokenClient`; `events().publish` deprecated → `#[contractevent]`. OpenZeppelin Stellar crates 0.8.0 require soroban-sdk ^28. stellar-cli 30.0.1 release digest verified; builds `wasm32v1-none` | crate source, crates.io API, GitHub release | P0-T05/T10 | 2026-12-16 | ✅ |
| V25 | `stellar/quickstart:latest` (digest `fcf2846f…`, 2026-12-03): stellar-core v30.0.0, stellar-rpc v30.0.1, Protocol 30. `--local --enable core,rpc` (no Horizon) serves RPC at `http://localhost:8000/rpc` and friendbot at `/friendbot` (friendbot uses RPC when Horizon is off); `getNetwork` returns `Standalone Network ; February 2017`; healthy (`getHealth`) about 16 s after start; ledger retention window 120 960 | running container | P1-T06 | 2026-12-16 | ✅ |
| V26 | pnpm 12 `minimumReleaseAge` (minutes) blocks versions younger than the threshold at install and deploy; also checked by `pnpm deploy`, which then needs registry metadata (no `--offline`) | installed pnpm 12.29.0 behaviour | P1-T01, P1-T06 | 2026-12-16 | ✅ |
| V27 | `uuid` 14.0.3: ESM, `v7(options?)` returns a lower-case string (RFC 9562 version 7, crypto RNG, monotonic within a millisecond); `parse` returns `Uint8Array`; `validate` accepts only RFC versions plus nil/max, so it is not used for TypeID decoding (spec allows any variant) | installed `dist/*.d.ts` | P2-T01 | 2026-12-16 | ✅ |
| V28 | TypeID spec v0.3.0: prefix `^([a-z]([a-z_]{0,61}[a-z])?)?$`, 26-char Crockford base32 suffix (lower-case, first char ≤ `7`), separator only with a prefix; official vectors (9 valid, 21 invalid) all pass | https://github.com/jetify-com/typeid/tree/23d60e701166f783b9f7175a9114ebfd4bcc22e3/spec | test vectors in `packages/core/test/fixtures/typeid-spec` | 2026-12-16 | ✅ |

## Open items (to close in P0 or later)

| # | Question | Phase |
|---|---|---|
| O1 | Does a filter without `contractIds` match events from any contract? Max topic arrays per filter? | P0-T07 · ✅ closed (V16, V17) |
| O2 | Is the 4th topic (`sep0011_asset`) present on muxed SAC transfers? | P0-T07 · ✅ closed (V16, V20) |
| O3 | RPC event `id` format → how to derive `event_index` reliably | P0-T07 · ✅ closed (V18) |
| O4 | Are events ever returned for failed transactions (besides fee events)? | P0-T09 · ✅ closed (V20) |
| O5 | Official finality statement; measured close time | P0-T11 · ⏳ close time ✅ (V9); explicit finality wording still open |
| O6 | State archival/TTL guidance for vault instance + SAC balances (CAP-66 auto-restore?) | P0-T12 · ✅ closed (V22) |
| O7 | OpenZeppelin Stellar Contracts: crate name, version, soroban-sdk 30 compatibility | P0-T05 · ✅ closed (V24): not compatible yet → D-P3 |
| O8 | `Asset#contractId(networkPassphrase)` name and behaviour in SDK 17.5 | P0-T04 · ✅ closed (V15) |
| O9 | Recommended Rust Wasm target for soroban-sdk 30 | P0-T05 · ✅ closed (V24) |
| O10 | Better Auth org plugin custom roles / access control in 1.7.x | P5-T02 |
| O11 | Stellar quickstart local RPC URL/port and CI suitability | P1-T06 · ✅ closed (V25); CI use confirmed when the chain integration job lands (P3-T09) |
| O12 | pnpm option for minimum package release age (supply-chain delay) | P1-T01 · ✅ closed (V26): `minimumReleaseAge: 1440` in `pnpm-workspace.yaml` |
