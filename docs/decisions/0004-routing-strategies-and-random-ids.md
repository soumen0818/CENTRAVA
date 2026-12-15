# ADR-0004: Routing strategies (W, M, memo) and random routing IDs

- **Status:** Accepted (founder confirmed 2026-12-16): W in the MVP; M + memo before the first pilots; random IDs
- **Date:** 2026-12-15

## Context
CAP-84 W addresses can only be paid through a Soroban SAC `transfer` call, and exchange and
wallet support is new (Protocol 30, Nov 2026). CAP-67 normalises M-address and memo routing into
the same `to_muxed_id` event field, so a single decoder can serve all three. Sequential routing
IDs let a mistyped memo credit a different real customer.

## Decision
1. A `RoutingStrategy` abstraction with three strategies: `stellar.muxed_contract` (W, MVP),
   `stellar.muxed_account` (M, Beta) and `stellar.memo_id` (G + MEMO_ID, Beta). Attribution
   is strategy-independent: `(destination base address, routing id)`.
2. Routing IDs are random, from a CSPRNG, in `[1, 2^63−1]`, unique per destination, never reused.
3. Deposit addresses are asset-agnostic. Assets are governed by a per-destination allow-list.
4. Persist `strategy`, `encoding_version`, `encoded_address` and the separate `routing_id` and
   destination so old routes always decode (spec §5.5).

## Consequences
- Pilots are not blocked by W-address support in senders' wallets.
- Typos become visible unmatched deposits instead of silent mis-credits.
- Random IDs are less human-friendly for memo users; mitigated by copy buttons and QR codes.

## Alternatives considered
- W only: maximum focus, but high adoption risk for exchange-originated deposits.
- All three strategies in the MVP: delays the protocol proof; G-account destinations add
  fee-event handling.
- Sequential IDs: simpler, but unsafe (mis-attribution on typo) and enumerable.
