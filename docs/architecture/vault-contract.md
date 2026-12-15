# Vault Contract (Soroban) — Open-Source Template

> **Status:** Proposed · **Related:** ADR-0003 (non-custodial), threat-model §5
> **Location:** `contracts/centrava-vault/` · **License:** Apache-2.0 (proposed, ADR-0013)
> **Toolchain:** Rust stable, `soroban-sdk = "=30.0.0"`, `stellar-cli >= 30.0.1`

## 1. Purpose and boundary

The vault is a **business-owned** smart contract that holds tokens received through W
addresses, and lets *the business* move them out under explicit controls.

- Centrava **publishes** the template, its tests and its build reproducibility instructions.
- The **business deploys** it with **their** admin key. Centrava stores only the `C…` address.
- Centrava **never** holds an admin, operator or pauser role in production vaults.

What the vault is **not**: a customer database, a router, or a per-customer balance store.
Per-customer accounting lives in Centrava's ledger, off-chain (spec §7.1).

## 2. Why receiving needs no code

SAC tokens credit a contract address directly. The balance lives in the SAC's storage, keyed by
the vault's address, and no trustline is needed. A transfer to `W…` credits the base `C…` and
emits `to_muxed_id` in the event. It does **not** call any vault function (spec §5.2). So the
vault only needs code for **outflows and administration**.

## 3. Interface (design sketch; verify signatures against soroban-sdk 30 in P3)

```rust
#[contract]
pub struct CentravaVault;

#[contractimpl]
impl CentravaVault {
    /// Called once at deploy (Soroban constructor).
    pub fn __constructor(env: Env, admin: Address);

    // ---- roles (admin only) ----
    pub fn grant_role(env: Env, role: Role, account: Address);   // Role::{Operator, Pauser}
    pub fn revoke_role(env: Env, role: Role, account: Address);
    pub fn has_role(env: Env, role: Role, account: Address) -> bool;
    pub fn transfer_admin(env: Env, new_admin: Address);          // two-step: propose …
    pub fn accept_admin(env: Env);                                 // … and accept

    // ---- token allow-list (admin only) ----
    pub fn set_token_allowed(env: Env, token: Address, allowed: bool);
    pub fn is_token_allowed(env: Env, token: Address) -> bool;

    // ---- emergency controls ----
    pub fn pause(env: Env, caller: Address);    // pauser or admin
    pub fn unpause(env: Env);                   // admin only
    pub fn is_paused(env: Env) -> bool;

    // ---- outflows (operator, when not paused) ----
    /// `to` is MuxedAddress so the business can withdraw to an exchange's M…/W… deposit address.
    pub fn withdraw(env: Env, operator: Address, token: Address, to: MuxedAddress, amount: i128);

    // ---- views ----
    pub fn balance(env: Env, token: Address) -> i128;   // token.balance(current_contract_address)
    pub fn version(env: Env) -> u32;

    // ---- upgrades (admin only) ----
    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>);
}
```

Implementation guidance:
- Prefer **OpenZeppelin Stellar Contracts** modules (access control, pausable, upgradeable)
  over hand-written role logic *(verify crate name, version and soroban-sdk 30 compatibility in
  P0; if unavailable, implement minimal equivalents with the same test suite)*.
- `withdraw`:
  1. `operator.require_auth()`; check `has_role(Operator, operator)`;
  2. `!is_paused()`;
  3. `is_token_allowed(token)`;
  4. `amount > 0`;
  5. `token::Client::new(&env, &token).transfer(&env.current_contract_address(), &to, &amount)`;
  6. emit a `withdraw` event `{operator, token, to (base), to_muxed_id?, amount}`.
- Never use a `MuxedAddress` (or anything containing one) as a storage key. The host rejects it
  (CAP-84). Store base address and ID separately if ever needed.
- Config lives in **instance storage**. Extend its TTL on every state-changing call, and
  document how the business extends TTL so the vault never becomes archived *(verify the current
  state-archival and auto-restore behaviour in P0)*.
- No `deposit` function. No per-customer storage. No PII. No secrets.

## 4. Admin and key-custody recommendations (shipped in the template README)

| Role | Recommended holder |
|---|---|
| Admin | a Stellar account with **native multisig** (e.g. 2-of-3 signers, thresholds set), or a smart account (C…) with a multisig policy. Never a single hot key. |
| Operator | the business's withdrawal service key (hot) with limited exposure: periodic sweeps to cold storage |
| Pauser | a separate key held by on-call staff, able to pause instantly but not withdraw |

Optional later features: per-token daily withdrawal caps, allow-listed recipient addresses, a
timelock on `upgrade`, CAP-87 ML-DSA authorization for admin actions (spec §5.3, only with a real
threat model).

## 5. Security requirements (before any business uses it on mainnet)

- Unit tests for every function and every auth failure (spec §17.1): init, admin auth, operator
  auth, unauthorized withdrawal, unsupported token, zero and negative amount, pause behaviour,
  balance query, correct transfer, events, upgrade auth, two-step admin transfer.
- Property and fuzz tests for `withdraw` arguments (`proptest` / `cargo-fuzz`).
- Reproducible build (`stellar contract build` with pinned toolchain). Publish the Wasm hash in
  the release notes. Deploy scripts verify the hash.
- An **independent security review** of the template before we recommend mainnet use (spec
  §7.4). The README MUST say "unaudited" until then.
- Integration test on the local network and testnet: deposit through W → withdraw through
  operator → Centrava sees both events → reconciliation passes.

## 6. Deployment flow (business side)

```bash
# with the business's own identity configured in stellar-cli
stellar contract deploy --wasm centrava_vault.wasm --source <business-admin> --network testnet \
  -- --admin <ADMIN_ADDRESS>
stellar contract invoke --id <C…> --source <business-admin> --network testnet \
  -- set_token_allowed --token <USDC_SAC_ID> --allowed true
```

The dashboard's "Add destination" flow shows these commands pre-filled, plus a link to the
template docs. Then the business pastes the resulting `C…`. A guided in-browser deploy using the
business's wallet (Freighter and others) is a Beta nice-to-have.
