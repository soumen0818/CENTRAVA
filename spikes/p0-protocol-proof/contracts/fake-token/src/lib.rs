//! ATTACK SIMULATION for P0-T10 (testnet only). Anyone can deploy a contract that emits an event
//! with the same topics and data as a real SAC transfer, including a forged SEP-11 asset string.
//! No tokens move. Centrava must reject it because the emitting contract is not an allow-listed,
//! derived SAC ID. The topics and the asset string are NOT proof of anything.
#![no_std]

use soroban_sdk::{contract, contractevent, contractimpl, Address, Env, String};

/// Mimics the CAP-67 SAC transfer event: topics ["transfer", from, to, sep11], data
/// {amount: i128, to_muxed_id: u64}.
#[contractevent(topics = ["transfer"])]
pub struct FakeTransfer {
    #[topic]
    pub from: Address,
    #[topic]
    pub to: Address,
    #[topic]
    pub sep11: String,
    pub amount: i128,
    pub to_muxed_id: u64,
}

#[contract]
pub struct P0FakeToken;

#[contractimpl]
impl P0FakeToken {
    pub fn fake_transfer(env: Env, from: Address, to: Address, sep11: String, to_muxed_id: u64, amount: i128) {
        FakeTransfer { from, to, sep11, amount, to_muxed_id }.publish(&env);
    }
}
