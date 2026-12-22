//! Storage layout.
//!
//! - Instance storage (one entry, loaded on every call): admin, pending admin, paused flag.
//! - Persistent storage, one entry each: role memberships and allow-listed tokens. These are
//!   kept out of the instance entry so their number can grow without making every call more
//!   expensive or hitting the ledger entry size limit.
//!
//! Keys hold base `Address`es only. A `MuxedAddress` is never stored: the host rejects muxed
//! addresses as storage keys (CAP-84), and the vault has no reason to remember recipients.
//!
//! TTL: the instance is extended on every state-changing call, and a persistent entry whenever
//! it is written or used by a withdrawal. Entries that do expire are archived, not deleted, and are
//! restored automatically by the next transaction that touches them (CAP-66).
use soroban_sdk::{Address, Env, contracttype};

/// Instance and persistent entries are extended to ~30 days when less than ~7 days remain.
pub const TTL_THRESHOLD: u32 = 120_960;
pub const TTL_EXTEND_TO: u32 = 518_400;

/// Roles the admin grants. The admin itself is not a role: it is stored once and changes only
/// through the two-step transfer.
#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Role {
    /// May withdraw allow-listed tokens while the vault is not paused.
    Operator,
    /// May pause withdrawals (not unpause, not withdraw).
    Pauser,
}

#[contracttype]
#[derive(Clone)]
pub(crate) enum DataKey {
    Admin,
    PendingAdmin,
    Paused,
    Member(Role, Address),
    Token(Address),
}

fn bump_instance(env: &Env) {
    env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn bump_persistent(env: &Env, key: &DataKey) {
    env.storage().persistent().extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

/// Call at the start of every state-changing function.
pub fn touch(env: &Env) {
    bump_instance(env);
}

pub fn admin(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&DataKey::Admin)
        .expect("the constructor sets the admin")
}

pub fn set_admin(env: &Env, admin: &Address) {
    env.storage().instance().set(&DataKey::Admin, admin);
}

pub fn pending_admin(env: &Env) -> Option<Address> {
    env.storage().instance().get(&DataKey::PendingAdmin)
}

pub fn set_pending_admin(env: &Env, pending: Option<&Address>) {
    match pending {
        Some(address) => env.storage().instance().set(&DataKey::PendingAdmin, address),
        None => env.storage().instance().remove(&DataKey::PendingAdmin),
    }
}

pub fn is_paused(env: &Env) -> bool {
    env.storage().instance().get(&DataKey::Paused).unwrap_or(false)
}

pub fn set_paused(env: &Env, paused: bool) {
    if paused {
        env.storage().instance().set(&DataKey::Paused, &true);
    } else {
        env.storage().instance().remove(&DataKey::Paused);
    }
}

pub fn has_role(env: &Env, role: Role, account: &Address) -> bool {
    env.storage().persistent().has(&DataKey::Member(role, account.clone()))
}

/// Returns true when the membership changed.
pub fn set_role(env: &Env, role: Role, account: &Address, member: bool) -> bool {
    let key = DataKey::Member(role, account.clone());
    let storage = env.storage().persistent();
    match (member, storage.has(&key)) {
        (true, false) => {
            storage.set(&key, &true);
            bump_persistent(env, &key);
            true
        }
        (false, true) => {
            storage.remove(&key);
            true
        }
        (true, true) => {
            bump_persistent(env, &key);
            false
        }
        (false, false) => false,
    }
}

pub fn is_token_allowed(env: &Env, token: &Address) -> bool {
    env.storage().persistent().has(&DataKey::Token(token.clone()))
}

/// Returns true when the allow-list changed.
pub fn set_token_allowed(env: &Env, token: &Address, allowed: bool) -> bool {
    let key = DataKey::Token(token.clone());
    let storage = env.storage().persistent();
    match (allowed, storage.has(&key)) {
        (true, false) => {
            storage.set(&key, &true);
            bump_persistent(env, &key);
            true
        }
        (false, true) => {
            storage.remove(&key);
            true
        }
        (true, true) => {
            bump_persistent(env, &key);
            false
        }
        (false, false) => false,
    }
}

/// Keeps the entries a withdrawal relied on alive.
pub fn bump_withdrawal_entries(env: &Env, operator: &Address, token: &Address) {
    bump_persistent(env, &DataKey::Member(Role::Operator, operator.clone()));
    bump_persistent(env, &DataKey::Token(token.clone()));
}
