//! # Centrava vault
//!
//! A business-owned Soroban contract that holds the tokens customers pay to their W… deposit
//! addresses, and lets the business move them out under explicit controls
//! (docs/architecture/vault-contract.md).
//!
//! **TESTNET ONLY. UNAUDITED.** Do not hold real value in it before an independent security review.
//!
//! - Receiving needs no code: a Stellar Asset Contract credits this contract's address directly,
//!   also for transfers to a W… address whose base is this contract (CAP-84).
//! - Non-custodial (ADR-0003): the business deploys it with its own admin. Centrava holds no role.
//! - Roles: one admin (two-step transfer), any number of operators (withdraw) and pausers (pause).
//! - Withdrawals: operator only, allow-listed tokens only, positive amounts, not while paused. The
//!   recipient is a `MuxedAddress`, so a business can withdraw to an exchange's M… or W… address.
//! - No per-customer storage, no personal data, no secrets.
#![no_std]

mod errors;
mod events;
mod storage;

#[cfg(test)]
mod test;
#[cfg(test)]
mod test_properties;

use soroban_sdk::{Address, BytesN, ContractExecutable, Env, MuxedAddress, contract, contractimpl, token};

pub use crate::errors::VaultError;
pub use crate::events::{
    AdminTransferCancelled, AdminTransferStarted, AdminTransferred, RoleGranted, RoleRevoked, TokenAllowed, Upgraded,
    VaultPaused, VaultUnpaused, Withdraw,
};
pub use crate::storage::{Role, TTL_EXTEND_TO, TTL_THRESHOLD};

/// Bumped when the contract's interface or behaviour changes.
#[cfg(not(feature = "upgrade-test-fixture"))]
pub const VERSION: u32 = 1;
/// Only in the Wasm the upgrade test installs (built with `--features upgrade-test-fixture`).
/// Never build a release with this feature.
#[cfg(feature = "upgrade-test-fixture")]
pub const VERSION: u32 = 2;

#[contract]
pub struct CentravaVault;

/// Loads the admin and requires its authorization.
fn require_admin(env: &Env) -> Address {
    let admin = storage::admin(env);
    admin.require_auth();
    admin
}

#[contractimpl]
impl CentravaVault {
    /// Runs once, at deployment. `admin` should be a multisig account or smart account owned by the
    /// business (see the README), never a single hot key.
    pub fn __constructor(env: Env, admin: Address) {
        storage::set_admin(&env, &admin);
        storage::touch(&env);
    }

    // ---- views -------------------------------------------------------------------------------

    pub fn admin(env: Env) -> Address {
        storage::admin(&env)
    }

    /// The proposed next admin, while a transfer is waiting for acceptance.
    pub fn pending_admin(env: Env) -> Option<Address> {
        storage::pending_admin(&env)
    }

    pub fn has_role(env: Env, role: Role, account: Address) -> bool {
        storage::has_role(&env, role, &account)
    }

    pub fn is_token_allowed(env: Env, token: Address) -> bool {
        storage::is_token_allowed(&env, &token)
    }

    pub fn is_paused(env: Env) -> bool {
        storage::is_paused(&env)
    }

    /// The vault's balance of `token`, read from the token contract.
    pub fn balance(env: Env, token: Address) -> i128 {
        token::TokenClient::new(&env, &token).balance(&env.current_contract_address())
    }

    pub fn version(_env: Env) -> u32 {
        VERSION
    }

    // ---- roles and allow-list (admin) --------------------------------------------------------

    pub fn grant_role(env: Env, role: Role, account: Address) {
        let admin = require_admin(&env);
        storage::touch(&env);
        if storage::set_role(&env, role, &account, true) {
            RoleGranted { role, account, admin }.publish(&env);
        }
    }

    pub fn revoke_role(env: Env, role: Role, account: Address) {
        let admin = require_admin(&env);
        storage::touch(&env);
        if storage::set_role(&env, role, &account, false) {
            RoleRevoked { role, account, admin }.publish(&env);
        }
    }

    /// Only allow-listed tokens can be withdrawn. Allow-list the verified Stellar Asset Contracts
    /// of the assets the business accepts (Centrava shows their derived IDs).
    pub fn set_token_allowed(env: Env, token: Address, allowed: bool) {
        let admin = require_admin(&env);
        storage::touch(&env);
        if storage::set_token_allowed(&env, &token, allowed) {
            TokenAllowed { token, allowed, admin }.publish(&env);
        }
    }

    // ---- admin transfer (two steps) ----------------------------------------------------------

    /// Step one: the admin proposes `new_admin`. Nothing changes until `new_admin` accepts, so a
    /// typo cannot lock the business out. Proposing again replaces the earlier proposal.
    ///
    /// # Errors
    /// [`VaultError::AdminUnchanged`] when `new_admin` is already the admin.
    pub fn transfer_admin(env: Env, new_admin: Address) -> Result<(), VaultError> {
        let admin = require_admin(&env);
        if new_admin == admin {
            return Err(VaultError::AdminUnchanged);
        }
        storage::touch(&env);
        storage::set_pending_admin(&env, Some(&new_admin));
        AdminTransferStarted {
            admin,
            pending: new_admin,
        }
        .publish(&env);
        Ok(())
    }

    /// The admin withdraws a proposal that has not been accepted.
    ///
    /// # Errors
    /// [`VaultError::NoPendingAdmin`] when no transfer is in progress.
    pub fn cancel_admin_transfer(env: Env) -> Result<(), VaultError> {
        let admin = require_admin(&env);
        let pending = storage::pending_admin(&env).ok_or(VaultError::NoPendingAdmin)?;
        storage::touch(&env);
        storage::set_pending_admin(&env, None);
        AdminTransferCancelled { admin, pending }.publish(&env);
        Ok(())
    }

    /// Step two: the proposed admin accepts, proving it controls the new key.
    ///
    /// # Errors
    /// [`VaultError::NoPendingAdmin`] when no transfer is in progress.
    pub fn accept_admin(env: Env) -> Result<(), VaultError> {
        let pending = storage::pending_admin(&env).ok_or(VaultError::NoPendingAdmin)?;
        pending.require_auth();
        let previous = storage::admin(&env);
        storage::touch(&env);
        storage::set_admin(&env, &pending);
        storage::set_pending_admin(&env, None);
        AdminTransferred {
            previous,
            new_admin: pending,
        }
        .publish(&env);
        Ok(())
    }

    // ---- emergency controls ------------------------------------------------------------------

    /// Stops withdrawals at once. `caller` must be a pauser or the admin. Pausing a paused vault
    /// changes nothing.
    ///
    /// # Errors
    /// [`VaultError::Unauthorized`] when `caller` is neither the admin nor a pauser.
    pub fn pause(env: Env, caller: Address) -> Result<(), VaultError> {
        caller.require_auth();
        if caller != storage::admin(&env) && !storage::has_role(&env, Role::Pauser, &caller) {
            return Err(VaultError::Unauthorized);
        }
        storage::touch(&env);
        if !storage::is_paused(&env) {
            storage::set_paused(&env, true);
            VaultPaused { by: caller }.publish(&env);
        }
        Ok(())
    }

    /// Resumes withdrawals. Admin only: a stolen pauser key can stop the vault but never restart it.
    pub fn unpause(env: Env) {
        let admin = require_admin(&env);
        storage::touch(&env);
        if storage::is_paused(&env) {
            storage::set_paused(&env, false);
            VaultUnpaused { by: admin }.publish(&env);
        }
    }

    // ---- outflows ----------------------------------------------------------------------------

    /// Sends `amount` of `token` from the vault to `to` (G…, C…, M… or W…).
    ///
    /// Checks, in order: the operator's authorization and role, not paused, token allow-listed,
    /// amount > 0, recipient is not the vault itself.
    ///
    /// # Errors
    /// [`VaultError::Unauthorized`], [`VaultError::Paused`], [`VaultError::TokenNotAllowed`],
    /// [`VaultError::NonPositiveAmount`] or [`VaultError::RecipientIsVault`], in that order. A
    /// balance that is too small makes the token contract fail the call.
    pub fn withdraw(
        env: Env,
        operator: Address,
        token: Address,
        to: MuxedAddress,
        amount: i128,
    ) -> Result<(), VaultError> {
        operator.require_auth();
        if !storage::has_role(&env, Role::Operator, &operator) {
            return Err(VaultError::Unauthorized);
        }
        if storage::is_paused(&env) {
            return Err(VaultError::Paused);
        }
        if !storage::is_token_allowed(&env, &token) {
            return Err(VaultError::TokenNotAllowed);
        }
        if amount <= 0 {
            return Err(VaultError::NonPositiveAmount);
        }
        let vault = env.current_contract_address();
        let recipient = to.address();
        if recipient == vault {
            return Err(VaultError::RecipientIsVault);
        }
        storage::touch(&env);
        storage::bump_withdrawal_entries(&env, &operator, &token);
        token::TokenClient::new(&env, &token).transfer(&vault, &to, &amount);
        Withdraw {
            operator,
            token,
            to: recipient,
            to_muxed_id: to.id(),
            amount,
        }
        .publish(&env);
        Ok(())
    }

    // ---- upgrades ----------------------------------------------------------------------------

    /// Replaces the contract code with already-uploaded Wasm. Admin only. Storage is kept, so the
    /// new code must read the same layout.
    ///
    /// Only a Wasm hash is accepted, never a CAP-85 executable reference: with a reference, the
    /// owner of another contract would control this vault's code.
    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) {
        let admin = require_admin(&env);
        storage::touch(&env);
        env.deployer()
            .update_current_contract(ContractExecutable::Wasm(new_wasm_hash.clone()));
        Upgraded { admin, new_wasm_hash }.publish(&env);
    }
}
