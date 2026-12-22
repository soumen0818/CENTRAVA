# Centrava vault (Soroban contract)

> [!WARNING]
> **TESTNET ONLY. UNAUDITED.** This contract has not had an independent security review. Do not
> hold real value in it on mainnet. Centrava will say so here when a review is complete.

A business-owned smart contract that holds the tokens customers pay to their W… deposit
addresses, and lets the business move them out under explicit controls. Design:
[vault-contract.md](../../docs/architecture/vault-contract.md).

| | |
|---|---|
| **Status** | Done: contract, unit and property tests (P3-T07). Next: reproducible build and deploy scripts (P3-T08) |
| **Toolchain** | Rust 1.100.1 (pinned in `../rust-toolchain.toml`), `soroban-sdk = "=30.0.0"`, stellar-cli ≥ 30.0.1 |
| **License** | pending ([ADR-0013](../../docs/decisions/0013-licensing.md), proposed Apache-2.0) |

## How it works

- **Receiving needs no code.** A Stellar Asset Contract credits the vault's address directly, also
  for payments to a W… address whose base is the vault (CAP-84). No vault function runs.
- **Non-custodial.** The business deploys the vault with its own admin. Centrava stores only the
  vault's `C…` address and never holds a role.
- **No customer data.** No per-customer storage, no personal data, no secrets. Customer balances
  live in Centrava's ledger, off-chain.

## Roles and key custody

| Role | Can | Recommended holder |
|---|---|---|
| Admin (one) | grant and revoke roles, edit the token allow-list, unpause, upgrade, hand over admin (two steps) | a Stellar account with **native multisig** (for example 2-of-3, thresholds set), or a smart account with a multisig policy. **Never a single hot key.** |
| Operator (any number) | withdraw allow-listed tokens while not paused | the business's withdrawal service key (hot), with limited exposure: sweep to cold storage regularly |
| Pauser (any number) | pause withdrawals (not unpause, not withdraw) | a separate key held by on-call staff |

The admin can also pause. The admin is not an operator unless it grants itself the role. A stolen
pauser key can stop withdrawals but never restart them.

## Interface

| Function | Who | What |
|---|---|---|
| `__constructor(admin)` | deployer | sets the admin |
| `grant_role(role, account)` / `revoke_role(role, account)` | admin | `Operator` or `Pauser` |
| `set_token_allowed(token, allowed)` | admin | only allow-listed tokens can be withdrawn; allow-list the verified SAC IDs Centrava shows |
| `transfer_admin(new_admin)` → `accept_admin()` | admin, then the new admin | two steps, so a typo cannot lock the business out; `cancel_admin_transfer()` withdraws a proposal |
| `pause(caller)` / `unpause()` | pauser or admin / admin | pause stops withdrawals; both are idempotent |
| `withdraw(operator, token, to, amount)` | operator | `to` is G…, C…, M… or W… (a `MuxedAddress`), so withdrawals to exchange deposit addresses work |
| `upgrade(new_wasm_hash)` | admin | replaces the code with already-uploaded Wasm; storage is kept |
| `admin()`, `pending_admin()`, `has_role(role, account)`, `is_token_allowed(token)`, `is_paused()`, `balance(token)`, `version()` | anyone | views |

`withdraw` checks, in this order: the operator's signature and role, not paused, token
allow-listed, amount > 0, recipient is not the vault itself. A balance that is too small makes the
token contract fail the call.

### Errors

| Code | Name | When |
|---|---|---|
| 1 | `Unauthorized` | the caller signed but lacks the role (withdraw, pause) |
| 2 | `Paused` | withdraw while paused |
| 3 | `TokenNotAllowed` | token not on the allow-list |
| 4 | `NonPositiveAmount` | amount ≤ 0 |
| 5 | `NoPendingAdmin` | accept or cancel without a proposal |
| 6 | `RecipientIsVault` | withdraw to the vault itself (also its own W… address) |
| 7 | `AdminUnchanged` | `transfer_admin` to the current admin |

A missing signature fails at the host's authorization check, before any of these.

### Events

The first topic is the event name. `withdraw` (`operator`, `token` topics; data `to` base address,
`to_muxed_id` when the recipient was M… or W…, `amount`), `role_granted`, `role_revoked`,
`token_allowed`, `vault_paused`, `vault_unpaused`, `admin_transfer_started`,
`admin_transfer_cancelled`, `admin_transferred`, `upgraded`. Role and allow-list events are only
published when something changed. Centrava records money movements from the token contract's own
`transfer` events; these are the audit trail of who did what.

## Storage and expiry (TTL)

- Instance storage: admin, pending admin, paused flag. Persistent storage: one entry per role
  membership and per allow-listed token.
- Every state-changing call extends the instance to about 30 days (518,400 ledgers) when less
  than about 7 days remain; role and token entries are extended when written and when a withdrawal
  uses them.
- A vault that only receives payments never runs its own code, so nothing extends its TTL. Expired
  entries are archived, not deleted, and the next transaction that touches them restores them
  (CAP-66). Centrava monitors the TTL and alerts before expiry. Anyone can extend a TTL
  (`stellar contract extend`), no role needed.
- A `MuxedAddress` is never stored (CAP-84 forbids it as a key, and the vault has no reason to keep
  one). A test scans all storage after M… and W… withdrawals to prove it.

## Upgrades

`upgrade` takes the hash of Wasm that is already uploaded (`stellar contract upload`). It accepts
only a Wasm hash, never a CAP-85 executable reference, because with a reference another contract's
owner would control the vault's code. New code must read the same storage layout. A timelock on
upgrades is a planned option.

## Build and test

From the repository root (Rust toolchain and stellar-cli on `PATH`):

| Command | What it does |
|---|---|
| `pnpm contracts:build` | release Wasm: `contracts/target/wasm32v1-none/release/centrava_vault.wasm` |
| `pnpm contracts:test` | builds the upgrade-test fixture (separate target directory), then runs 30 unit tests and a 200-case property test |
| `pnpm contracts:lint` | `cargo fmt --check` and `cargo clippy` (pedantic, warnings are errors) |

The `upgrade-test-fixture` feature exists only for the upgrade test (it reports `version() = 2`).
Never build a release with it.

## Deploy (testnet)

```bash
stellar contract deploy --wasm contracts/target/wasm32v1-none/release/centrava_vault.wasm \
  --source <business-admin> --network testnet -- --admin <ADMIN_ADDRESS>
stellar contract invoke --id <VAULT_C_ADDRESS> --source <business-admin> --network testnet \
  -- set_token_allowed --token <SAC_ID> --allowed true
stellar contract invoke --id <VAULT_C_ADDRESS> --source <business-admin> --network testnet \
  -- grant_role --role Operator --account <OPERATOR_ADDRESS>
```

Deploy scripts with Wasm-hash verification come with P3-T08.
