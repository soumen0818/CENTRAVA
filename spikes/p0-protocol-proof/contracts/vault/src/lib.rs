//! P0 spike vault: the smallest business-owned vault that proves the flow.
//! TESTNET ONLY. UNAUDITED. The production template (P3) adds roles, pause, allow-list, upgrade.
//!
//! Receiving needs no code: SAC transfers credit this contract's address directly, including
//! transfers sent to a W… (muxed contract) address whose base is this contract.
#![no_std]

use soroban_sdk::{contract, contracterror, contractimpl, contracttype, token, Address, Env, MuxedAddress};

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Admin,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum VaultError {
    NonPositiveAmount = 1,
}

/// Instance TTL policy (ledgers): extend to ~30 days when less than ~7 days remain.
const TTL_THRESHOLD: u32 = 120_960;
const TTL_EXTEND_TO: u32 = 518_400;

#[contract]
pub struct P0Vault;

#[contractimpl]
impl P0Vault {
    /// Runs once at deploy. The admin is the business's own key (non-custodial, ADR-0003).
    pub fn __constructor(env: Env, admin: Address) {
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    pub fn admin(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Admin).expect("initialised by constructor")
    }

    /// Admin-only outflow. `to` may be G…, C…, M… or W….
    pub fn withdraw(env: Env, token: Address, to: MuxedAddress, amount: i128) -> Result<(), VaultError> {
        let admin = Self::admin(env.clone());
        admin.require_auth();
        if amount <= 0 {
            return Err(VaultError::NonPositiveAmount);
        }
        env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        token::TokenClient::new(&env, &token).transfer(&env.current_contract_address(), &to, &amount);
        Ok(())
    }

    pub fn balance(env: Env, token: Address) -> i128 {
        token::TokenClient::new(&env, &token).balance(&env.current_contract_address())
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::Address as _;
    use soroban_sdk::token::StellarAssetClient;

    fn setup() -> (Env, Address, Address, P0VaultClient<'static>) {
        let env = Env::default();
        let admin = Address::generate(&env);
        let issuer = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(issuer);
        let vault_id = env.register(P0Vault, (admin.clone(),));
        let client = P0VaultClient::new(&env, &vault_id);
        env.mock_all_auths();
        StellarAssetClient::new(&env, &sac.address()).mint(&vault_id, &1_000);
        (env, admin, sac.address(), client)
    }

    #[test]
    fn constructor_sets_admin() {
        let (_env, admin, _token, vault) = setup();
        assert_eq!(vault.admin(), admin);
    }

    #[test]
    fn admin_can_withdraw() {
        let (env, _admin, token, vault) = setup();
        let to = Address::generate(&env);
        vault.withdraw(&token, &MuxedAddress::from(&to), &400);
        assert_eq!(vault.balance(&token), 600);
        assert_eq!(token::TokenClient::new(&env, &token).balance(&to), 400);
    }

    #[test]
    fn rejects_non_positive_amount() {
        let (env, _admin, token, vault) = setup();
        let to = MuxedAddress::from(Address::generate(&env));
        assert_eq!(vault.try_withdraw(&token, &to, &0), Err(Ok(VaultError::NonPositiveAmount)));
        assert_eq!(vault.try_withdraw(&token, &to, &-5), Err(Ok(VaultError::NonPositiveAmount)));
    }

    #[test]
    #[should_panic]
    fn non_admin_cannot_withdraw() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
        let vault_id = env.register(P0Vault, (admin,));
        let vault = P0VaultClient::new(&env, &vault_id);
        // No mocked auths: admin.require_auth() must fail.
        let to = MuxedAddress::from(Address::generate(&env));
        vault.withdraw(&sac.address(), &to, &1);
    }
}
