# P0 Protocol Proof (spike)

A **spike** is a short experiment that answers a risky technical question before the real build
starts. This one answers the question:

> **Does Stellar really behave the way Centrava's architecture assumes?** In particular: CAP-84
> W addresses, CAP-67 unified events, and the fake-token defence.

It runs against **Stellar Testnet only**. The code is deliberately simple ("throwaway quality").
Its value is the **evidence**: the recorded testnet responses in [`fixtures/`](fixtures/) and the
[P0 report](../../docs/research/p0-report.md). The production versions of this logic will be
written in `packages/stellar` and `contracts/` from Phase 1.

**Result: all checks passed (2026-12-16). Recommendation: GO.**

## Prerequisites

| Tool | Version |
|---|---|
| Node.js | 26.15.0 (see `.nvmrc`) |
| pnpm | 12.29.0 |
| Rust | stable, with `rustup target add wasm32v1-none` |
| stellar-cli | ≥ 30.0.1 |

The scripts create their own testnet identities and fund them with Friendbot. Keys are stored by
`stellar-cli` in its own config directory, outside this repository. They are testnet keys with
no real value.

## Run it

```bash
pnpm install
pnpm spike:all     # every step below, in order
```

Every step is **idempotent or resumable**. Re-running never sends the same payment twice: steps
check the chain or `fixtures/state.json` first.

| Script | Plan task | What it proves |
|---|---|---|
| `spike:setup` | P0-T03 | Creates and funds the identities: `issuer`, `sender` (plays the customer), `admin` (plays the business), `attacker` |
| `spike:asset` | P0-T04 | Issues a test token `CTEST`, deploys its SAC, and checks that SDK-derived contract IDs equal the on-chain ones |
| `spike:vault` | P0-T05 | Builds both contracts and deploys the vault, owned by the **admin** (business) key |
| `spike:w-transfers` | P0-T06 | Sends token transfers to W addresses: IDs 1001, 1002, a random 63-bit ID, 2^63−1, and XLM |
| `spike:w-events` | P0-T07 | Reads events with `getEvents`, decodes them, checks every deposit maps to the right ID, and probes RPC limits |
| `spike:classic-memo` | P0-T08 | Classic payments with every memo type and to M addresses (groundwork for the Beta) |
| `spike:mint-withdraw-failure` | P0-T09 | Issuer → W emits `mint`; vault withdrawal emits an outbound `transfer`; failed transactions emit nothing |
| `spike:fake-token` | P0-T10 | An attacker contract forges a perfect copy of a transfer event; the allow-list rejects it |
| `spike:network` | P0-T11/T12 | Measures ledger close times and RPC retention; reads storage TTLs |

Contract unit tests: `cd contracts && cargo test`.

## Layout

```
p0-protocol-proof/
├── src/
│   ├── lib/
│   │   ├── config.ts      ← network constants (testnet only), identities, fixture writer
│   │   ├── tx.ts          ← build, sign, submit, confirm; shared state file
│   │   └── events.ts      ← getEvents paging + CAP-67 event decoder (reference for packages/stellar)
│   └── *.ts               ← one script per step (table above)
├── contracts/             ← Cargo workspace
│   ├── vault/             ← minimal business-owned vault (constructor, withdraw, balance) + tests
│   └── fake-token/        ← ATTACK SIMULATION: emits a forged SAC-style transfer event
└── fixtures/              ← raw RPC responses, decoded results, summaries, state.json
```

## Notes

- A **testnet reset** deletes these accounts and contracts. The fixtures remain the permanent
  record.
- Findings that changed our docs (SDK 17 XDR style, balance-helper quirks, OpenZeppelin
  compatibility) are listed in the [P0 report](../../docs/research/p0-report.md) §4.
