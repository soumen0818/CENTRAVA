//! Property tests for `withdraw` (vault-contract.md §5): for random inputs, a withdrawal succeeds
//! exactly when every rule holds, and money is conserved either way.
extern crate std;

use proptest::prelude::*;
use soroban_sdk::testutils::{Address as _, MuxedAddress as _};
use soroban_sdk::token::{StellarAssetClient, TokenClient};
use soroban_sdk::{Address, Env, MuxedAddress};

use crate::{CentravaVault, CentravaVaultClient, Role, VaultError};

#[derive(Debug, Clone)]
struct Case {
    balance: i128,
    amount: i128,
    is_operator: bool,
    paused: bool,
    allowed: bool,
    /// 0 = C…, 1 = G…, 2 = M…, 3 = W…
    recipient_kind: u8,
    mux_id: u64,
}

fn amounts() -> impl Strategy<Value = i128> {
    prop_oneof![
        Just(0_i128),
        Just(-1_i128),
        Just(i128::MIN),
        Just(i128::MAX),
        1_i128..=2_000_000,
        any::<i128>(),
    ]
}

fn cases() -> impl Strategy<Value = Case> {
    (
        0_i128..=1_000_000,
        amounts(),
        any::<bool>(),
        any::<bool>(),
        any::<bool>(),
        0_u8..4,
        any::<u64>(),
    )
        .prop_map(
            |(balance, amount, is_operator, paused, allowed, recipient_kind, mux_id)| Case {
                balance,
                amount,
                is_operator,
                paused,
                allowed,
                recipient_kind,
                mux_id,
            },
        )
}

/// What the rules say should happen, independent of the contract code.
fn expected(case: &Case) -> Result<(), Option<VaultError>> {
    if !case.is_operator {
        return Err(Some(VaultError::Unauthorized));
    }
    if case.paused {
        return Err(Some(VaultError::Paused));
    }
    if !case.allowed {
        return Err(Some(VaultError::TokenNotAllowed));
    }
    if case.amount <= 0 {
        return Err(Some(VaultError::NonPositiveAmount));
    }
    if case.amount > case.balance {
        return Err(None); // the token contract refuses (insufficient balance)
    }
    Ok(())
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 200, ..ProptestConfig::default() })]

    #[test]
    fn withdraw_follows_the_rules_and_conserves_money(case in cases()) {
        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let id = env.register(CentravaVault, (admin,));
        let vault = CentravaVaultClient::new(&env, &id);
        let token = env.register_stellar_asset_contract_v2(Address::generate(&env)).address();
        let caller = Address::generate(&env);
        if case.is_operator { vault.grant_role(&Role::Operator, &caller); }
        if case.allowed { vault.set_token_allowed(&token, &true); }
        if case.paused { vault.pause(&vault.admin()); }
        if case.balance > 0 { StellarAssetClient::new(&env, &token).mint(&id, &case.balance); }

        let contract = Address::generate(&env);
        let muxed_account = MuxedAddress::new(MuxedAddress::generate(&env), case.mux_id);
        let (to, base) = match case.recipient_kind {
            0 => (MuxedAddress::from(&contract), contract.clone()),
            1 => (MuxedAddress::from(muxed_account.address()), muxed_account.address()),
            2 => (muxed_account.clone(), muxed_account.address()),
            _ => (MuxedAddress::new(contract.clone(), case.mux_id), contract.clone()),
        };
        crate::test::open_trustline(&env, &token, &muxed_account.address()); // G… recipients need a trustline
        let tokens = TokenClient::new(&env, &token);
        let result = vault.try_withdraw(&caller, &token, &to, &case.amount);

        match expected(&case) {
            Ok(()) => {
                prop_assert_eq!(result, Ok(Ok(())));
                prop_assert_eq!(tokens.balance(&id), case.balance - case.amount);
                prop_assert_eq!(tokens.balance(&base), case.amount);
            }
            Err(error) => {
                match error {
                    Some(code) => prop_assert_eq!(result, Err(Ok(code))),
                    None => prop_assert!(result.is_err()),
                }
                prop_assert_eq!(tokens.balance(&id), case.balance, "a refused withdrawal moves nothing");
                prop_assert_eq!(tokens.balance(&base), 0);
            }
        }
    }
}
