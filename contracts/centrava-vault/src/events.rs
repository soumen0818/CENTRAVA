//! Events the vault publishes. Each has a fixed first topic: the struct name in snake case
//! (`withdraw`, `role_granted`, …). Fields marked `#[topic]` follow it; the rest form the data map.
//! A `None` field is left out of the map.
//!
//! Centrava's indexer does not need these to record money movements (the token contract's own
//! `transfer` event is the evidence); they are the audit trail of who did what in the vault.
use soroban_sdk::{Address, BytesN, contractevent};

use crate::storage::Role;

/// Tokens left the vault.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Withdraw {
    #[topic]
    pub operator: Address,
    #[topic]
    pub token: Address,
    /// Base address of the recipient (G… or C…), as in the token's own event.
    pub to: Address,
    /// The ID of an M… or W… recipient; absent for a plain address.
    pub to_muxed_id: Option<u64>,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RoleGranted {
    #[topic]
    pub role: Role,
    #[topic]
    pub account: Address,
    pub admin: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RoleRevoked {
    #[topic]
    pub role: Role,
    #[topic]
    pub account: Address,
    pub admin: Address,
}

/// A token was added to or removed from the allow-list.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TokenAllowed {
    #[topic]
    pub token: Address,
    pub allowed: bool,
    pub admin: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultPaused {
    #[topic]
    pub by: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultUnpaused {
    #[topic]
    pub by: Address,
}

/// Step one of an admin change: the current admin proposed `pending`.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminTransferStarted {
    #[topic]
    pub admin: Address,
    #[topic]
    pub pending: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminTransferCancelled {
    #[topic]
    pub admin: Address,
    #[topic]
    pub pending: Address,
}

/// Step two: `new_admin` accepted and is now the admin.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminTransferred {
    #[topic]
    pub previous: Address,
    #[topic]
    pub new_admin: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Upgraded {
    #[topic]
    pub admin: Address,
    pub new_wasm_hash: BytesN<32>,
}
