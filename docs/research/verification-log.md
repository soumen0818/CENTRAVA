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
| V9 | Ledger close time and finality statement | SCP and ledger docs | fetched; neither page states a close time or reorg policy explicitly | 2026-12-15 | ⚠️ **open → P0-T11** |
| V10 | Exchange practice: Kraken supports M addresses since Dec 2022; memo-based pooled deposits common (Rhino.fi docs) | Kraken support, Rhino.fi docs, SDF muxed-accounts FAQ | web search | 2026-12-15 | ✅ supports ADR-0004 |
| V11 | Library versions: Next 16.5.1, React 19.3.1, NestJS 12.7.0 (Node ≥ 20), Nest CLI depends on TS ~6.0.2, TypeScript latest 7.0.2, Tailwind 4.3.5, Drizzle 0.45.4 / kit 0.31.11, Zod 4.6.7, Better Auth 1.7.30, pg-boss 12.42.1, Vitest 5.1.2, Playwright 1.66.0, Turborepo 2.11.14, pnpm 12.29.0, TanStack Query 5.108.7 / Table 9.3.1, Fumadocs 16.20.6, standardwebhooks 1.4.2, soroban-sdk 30.0.0, Node LTS 26.15.0, Postgres images 18.x and 19 available | npm registry, crates.io, nodejs.org, Docker Hub | `npm view`, APIs | 2026-12-15 | ✅ |
| V12 | WCAG contrast of spec palette (see design-system §3) | computed (WCAG 2.x relative luminance formula) | script | 2026-12-15 | ✅ several spec tokens fail AA as text; corrected tokens defined |
| V13 | Competitive landscape: Fireblocks, Circle, Bridge (Stripe), Alchemy webhooks, BVNK, Utila, Conduit, Anchorage cover adjacent parts; no source found comparing deposit-to-customer attribution directly | vendor and comparison pages (vendor-authored, treat as marketing) | web search | 2026-12-15 | ℹ️ supports "do not claim uniqueness"; deeper competitive brief in Track D |

## Open items (to close in P0 or later)

| # | Question | Phase |
|---|---|---|
| O1 | Does a filter without `contractIds` match events from any contract? Max topic arrays per filter? | P0-T07 |
| O2 | Is the 4th topic (`sep0011_asset`) present on muxed SAC transfers? | P0-T07 |
| O3 | RPC event `id` format → how to derive `event_index` reliably | P0-T07 |
| O4 | Are events ever returned for failed transactions (besides fee events)? | P0-T09 |
| O5 | Official finality statement; measured close time | P0-T11 |
| O6 | State archival/TTL guidance for vault instance + SAC balances (CAP-66 auto-restore?) | P0-T12 |
| O7 | OpenZeppelin Stellar Contracts: crate name, version, soroban-sdk 30 compatibility | P0-T05 |
| O8 | `Asset#contractId(networkPassphrase)` name and behaviour in SDK 17.5 | P0-T04 |
| O9 | Recommended Rust Wasm target for soroban-sdk 30 | P0-T05 |
| O10 | Better Auth org plugin custom roles / access control in 1.7.x | P5-T02 |
| O11 | Stellar quickstart local RPC URL/port and CI suitability | P1-T06 |
| O12 | pnpm option for minimum package release age (supply-chain delay) | P1-T07 |
