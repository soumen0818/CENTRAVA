# Vault Contract (Soroban) — Open-Source Template

> **Status:** Implemented (P3-T07, 2026-12-22): **testnet only, unaudited** · **Related:** ADR-0003 (non-custodial), threat-model §5
> **Location:** `contracts/centrava-vault/` · **License:** Apache-2.0 (ADR-0013)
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

## 3. Interface

> **Implemented (P3-T07):** `contracts/centrava-vault`, interface and behaviour documented in its
> [README](../../contracts/centrava-vault/README.md). Differences from the sketch below, all
> deliberate: `cancel_admin_transfer()` and the views `admin()` and `pending_admin()` were added;
> functions that can be refused return `Result<(), VaultError>` (codes 1–7 in the README);
> `pause`/`unpause` are idempotent (no event when nothing changes); `withdraw` also refuses the
> vault itself as recipient. Role memberships and allow-listed tokens are in **persistent**
> storage, one entry each, so their number can grow without enlarging the instance entry; admin,
> pending admin and the paused flag stay in instance storage. `upgrade` accepts only a Wasm hash,
> never a CAP-85 executable reference (that would hand control of the code to another contract's
> owner). Verified end to end on the local network: deploy → W payment (routing ID 1001) → operator
> withdrawal to an M address → `RpcEventSource` + `decodeEvent` read both movements back (V44).

> **P0 status (2026-12-16):** a minimal version (`__constructor(admin)`, `admin`, `withdraw`,
> `balance`) is proven on testnet: `spikes/p0-protocol-proof/contracts/vault`. Verified against
> soroban-sdk 30.0.0: `TokenInterface::transfer(env, from: Address, to: MuxedAddress, amount:
> i128)`; `MuxedAddress: From<Address>`; `env.register(Contract, (args,))` runs the constructor
> in tests.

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
- **OpenZeppelin Stellar Contracts** (crates `stellar-access`, `stellar-contract-utils`,
  `stellar-macros`; latest 0.8.0, 2026-10-20) require `soroban-sdk ^28`, so they are **not
  compatible with 30.0.0** yet (P0). Decision **D-P3** at the start of P3: use a compatible OZ
  release if one exists by then; otherwise implement minimal role and pause logic with the same
  test suite. Do not downgrade soroban-sdk. **Decided 2026-12-22:** OZ is still on ^28, so the
  vault has its own minimal role and pause logic (V44).
- soroban-sdk 30 API notes (P0): use `token::TokenClient` (`token::Client` is deprecated). Emit
  events with `#[contractevent]` structs (`env.events().publish` is deprecated).
- `withdraw`:
  1. `operator.require_auth()`; check `has_role(Operator, operator)`;
  2. `!is_paused()`;
  3. `is_token_allowed(token)`;
  4. `amount > 0`;
  5. `token::TokenClient::new(&env, &token).transfer(&env.current_contract_address(), &to, &amount)`;
  6. emit a `withdraw` event `{operator, token, to (base), to_muxed_id?, amount}`.
- Never use a `MuxedAddress` (or anything containing one) as a storage key. The host rejects it
  (CAP-84). Store base address and ID separately if ever needed.
- Config lives in **instance storage**. Extend its TTL on every state-changing call (P0 vault:
  extend to 518,400 ledgers ≈ 30 days when < 120,960 ≈ 7 days remain).
- State archival (P0, CAP-66): persistent and instance entries are **archived, not deleted**, at
  TTL 0, and are **auto-restored** by the next simulated `InvokeHostFunction` that touches them
  (extra fee). A vault that only *receives* never runs its own code, so it never extends its own
  TTL. Centrava does not watch the TTL yet; an expired vault still receives, and its next withdrawal
  restores it. Anyone can extend TTL (`stellar contract extend` /
  `ExtendFootprintTTLOp`) without any role on the vault.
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

### What a vault costs (measured 2026-12-28, V100)

On a local network with protocol 30, in XLM: a withdrawal 0.0013, allowing a token 0.0074, granting a role 0.0089, the first deposit
into a new vault 0.012 (paid by the sender). The **first** vault of a network also uploads the Wasm file and pays its rent, about 3 XLM
together; every later vault built from the same file pays about 0.01. Three compiler settings gave the same withdrawal fee, and the one
we use (`opt-level = "z"`) gives the smallest file, 11,065 bytes. Nothing to gain without a new contract version, so the published
Wasm hash stays.

## 5. Security requirements (before any business uses it on mainnet)

- Unit tests for every function and every auth failure (spec §17.1): init, admin auth, operator
  auth, unauthorized withdrawal, unsupported token, zero and negative amount, pause behaviour,
  balance query, correct transfer, events, upgrade auth, two-step admin transfer.
- Property and fuzz tests for `withdraw` arguments (`proptest` / `cargo-fuzz`).
- Reproducible build (`stellar contract build` with pinned toolchain). Publish the Wasm hash in
  the release notes. Deploy scripts verify the hash. **Done (P3-T08):** Rust 1.100.1, soroban-sdk
  30.0.0 and stellar-cli 30.0.1 pinned; the published hash lives in
  `contracts/centrava-vault/centrava_vault.wasm.sha256`; `scripts/contracts.sh verify` (run in
  CI) builds twice from clean (once from a copy at another path) and requires byte-identical Wasm
  equal to that hash; GitHub's runner and a local machine produce the same hash (V45).
  `pnpm stellar:deploy-vault` checks the hash before deploying and reads it back from the ledger
  after.
- An **independent security review** of the template before we recommend mainnet use (spec
  §7.4). The README MUST say "unaudited" until then.
- Integration test on the local network and testnet: deposit through W → withdraw through
  operator → Centrava sees both events → reconciliation passes.

## 6. Deployment flow (business side)

Use `pnpm stellar:deploy-vault` (P3-T08, documented in the
[vault README](../../contracts/centrava-vault/README.md#deploy)): it runs every check below
automatically. The manual equivalent:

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
