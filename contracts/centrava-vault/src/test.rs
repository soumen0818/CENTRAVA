//! Unit tests: the contract test list of testing-strategy.md §2.1 and vault-contract.md §5.
extern crate std;

use soroban_sdk::testutils::storage::{Instance as _, Persistent as _, Temporary as _};
use soroban_sdk::testutils::{
    Address as _, AuthorizedFunction, AuthorizedInvocation, Deployer as _, Events as _, MockAuth, MockAuthInvoke,
    MuxedAddress as _,
};
use soroban_sdk::token::{StellarAssetClient, TokenClient};
use soroban_sdk::xdr::{ScAddress, ScVal};
use soroban_sdk::{Address, BytesN, Env, Event as _, IntoVal, MuxedAddress, Symbol, TryFromVal, Val, vec};

use crate::storage::DataKey;
use crate::{
    AdminTransferCancelled, AdminTransferStarted, AdminTransferred, CentravaVault, CentravaVaultClient, Role,
    RoleGranted, RoleRevoked, TTL_EXTEND_TO, TokenAllowed, Upgraded, VaultError, VaultPaused, VaultUnpaused, Withdraw,
};

const START_BALANCE: i128 = 1_000_000;

/// Makes `address` (a G… account) able to hold `token`: creates the account entry, then the
/// trustline. On a real network the account owner does this; contracts need neither.
pub(crate) fn open_trustline(env: &Env, token: &Address, address: &Address) {
    use soroban_sdk::xdr::{
        AccountEntry, AccountEntryExt, LedgerEntry, LedgerEntryData, LedgerEntryExt, LedgerKey, LedgerKeyAccount,
        SequenceNumber, Thresholds,
    };
    let ScAddress::Account(account_id) = ScAddress::from(address) else {
        panic!("open_trustline needs an account address");
    };
    let key = LedgerKey::Account(LedgerKeyAccount {
        account_id: account_id.clone(),
    });
    let entry = LedgerEntry {
        last_modified_ledger_seq: 0,
        data: LedgerEntryData::Account(AccountEntry {
            account_id,
            balance: 0,
            flags: 0,
            home_domain: soroban_sdk::xdr::String32::default(),
            inflation_dest: None,
            num_sub_entries: 0,
            seq_num: SequenceNumber(0),
            thresholds: Thresholds([1; 4]),
            signers: soroban_sdk::xdr::VecM::default(),
            ext: AccountEntryExt::V0,
        }),
        ext: LedgerEntryExt::V0,
    };
    env.host()
        .add_ledger_entry(&std::rc::Rc::new(key), &std::rc::Rc::new(entry), None)
        .unwrap();
    StellarAssetClient::new(env, token).trust(address);
}

struct Setup<'a> {
    env: Env,
    id: Address,
    vault: CentravaVaultClient<'a>,
    admin: Address,
    operator: Address,
    pauser: Address,
    token: Address,
}

/// A vault with an operator, a pauser and one allow-listed token holding `START_BALANCE`.
fn setup<'a>() -> Setup<'a> {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let id = env.register(CentravaVault, (admin.clone(),));
    let vault = CentravaVaultClient::new(&env, &id);
    let operator = Address::generate(&env);
    let pauser = Address::generate(&env);
    let token = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    vault.grant_role(&Role::Operator, &operator);
    vault.grant_role(&Role::Pauser, &pauser);
    vault.set_token_allowed(&token, &true);
    StellarAssetClient::new(&env, &token).mint(&id, &START_BALANCE);
    Setup {
        env,
        id,
        vault,
        admin,
        operator,
        pauser,
        token,
    }
}

/// The single authorization the last call required: `(who, function, args)`.
fn expect_auth(s: &Setup, who: &Address, function: &str, args: soroban_sdk::Vec<Val>) {
    assert_eq!(
        s.env.auths(),
        std::vec![(
            who.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((s.id.clone(), Symbol::new(&s.env, function), args)),
                sub_invocations: std::vec![],
            }
        )]
    );
}

/// The vault's own events from the last call.
fn vault_events(s: &Setup) -> soroban_sdk::testutils::ContractEvents {
    s.env.events().all().filter_by_contract(&s.id)
}

fn token_balance(s: &Setup, who: &Address) -> i128 {
    TokenClient::new(&s.env, &s.token).balance(who)
}

// ---- init --------------------------------------------------------------------------------------

#[test]
fn constructor_sets_admin_and_nothing_else() {
    let env = Env::default();
    let admin = Address::generate(&env);
    let id = env.register(CentravaVault, (admin.clone(),));
    let vault = CentravaVaultClient::new(&env, &id);
    assert_eq!(vault.admin(), admin);
    assert_eq!(vault.pending_admin(), None);
    assert!(!vault.is_paused());
    assert!(!vault.has_role(&Role::Operator, &admin)); // the admin is not an operator by default
    assert_eq!(vault.version(), 1);
    assert!(env.deployer().get_contract_instance_ttl(&id) >= TTL_EXTEND_TO - 1);
}

// ---- admin auth --------------------------------------------------------------------------------

#[test]
fn admin_functions_require_the_admins_authorization() {
    let s = setup();
    let account = Address::generate(&s.env);
    s.vault.grant_role(&Role::Operator, &account);
    expect_auth(
        &s,
        &s.admin,
        "grant_role",
        (Role::Operator, account.clone()).into_val(&s.env),
    );
    s.vault.revoke_role(&Role::Operator, &account);
    expect_auth(
        &s,
        &s.admin,
        "revoke_role",
        (Role::Operator, account.clone()).into_val(&s.env),
    );
    s.vault.set_token_allowed(&s.token, &false);
    expect_auth(
        &s,
        &s.admin,
        "set_token_allowed",
        (s.token.clone(), false).into_val(&s.env),
    );
    s.vault.unpause();
    expect_auth(&s, &s.admin, "unpause", vec![&s.env]);
}

/// A vault in an Env with no mocked auth, plus a helper that authorizes exactly one call by `who`.
fn strict_setup<'a>() -> Setup<'a> {
    let s = setup();
    s.env.set_auths(&[]);
    s
}

fn authorize(s: &Setup, who: &Address, function: &str, args: soroban_sdk::Vec<Val>) {
    s.env.mock_auths(&[MockAuth {
        address: who,
        invoke: &MockAuthInvoke {
            contract: &s.id,
            fn_name: function,
            args,
            sub_invokes: &[],
        },
    }]);
}

#[test]
fn others_cannot_call_admin_functions() {
    let s = strict_setup();
    let attacker = Address::generate(&s.env);
    authorize(
        &s,
        &attacker,
        "grant_role",
        (Role::Operator, attacker.clone()).into_val(&s.env),
    );
    assert!(s.vault.try_grant_role(&Role::Operator, &attacker).is_err());
    assert!(!s.vault.has_role(&Role::Operator, &attacker));

    authorize(
        &s,
        &attacker,
        "revoke_role",
        (Role::Operator, s.operator.clone()).into_val(&s.env),
    );
    assert!(s.vault.try_revoke_role(&Role::Operator, &s.operator).is_err());
    assert!(s.vault.has_role(&Role::Operator, &s.operator));

    let fake = Address::generate(&s.env);
    authorize(
        &s,
        &attacker,
        "set_token_allowed",
        (fake.clone(), true).into_val(&s.env),
    );
    assert!(s.vault.try_set_token_allowed(&fake, &true).is_err());
    assert!(!s.vault.is_token_allowed(&fake));

    authorize(&s, &attacker, "transfer_admin", (attacker.clone(),).into_val(&s.env));
    assert!(s.vault.try_transfer_admin(&attacker).is_err());
    assert_eq!(s.vault.pending_admin(), None);

    let hash = BytesN::from_array(&s.env, &[7; 32]);
    authorize(&s, &attacker, "upgrade", (hash.clone(),).into_val(&s.env));
    assert!(s.vault.try_upgrade(&hash).is_err());
}

#[test]
fn an_operator_or_pauser_is_not_an_admin() {
    let s = strict_setup();
    for holder in [s.operator.clone(), s.pauser.clone()] {
        authorize(
            &s,
            &holder,
            "grant_role",
            (Role::Operator, holder.clone()).into_val(&s.env),
        );
        assert!(s.vault.try_grant_role(&Role::Operator, &holder).is_err());
        authorize(&s, &holder, "unpause", vec![&s.env]);
        assert!(s.vault.try_unpause().is_err());
    }
}

// ---- roles -------------------------------------------------------------------------------------

#[test]
fn grant_and_revoke_roles_with_events_only_on_change() {
    let s = setup();
    let account = Address::generate(&s.env);
    // `events().all()` covers the last contract call only, so events are checked right after it.
    s.vault.grant_role(&Role::Pauser, &account);
    assert_eq!(
        vault_events(&s),
        [RoleGranted {
            role: Role::Pauser,
            account: account.clone(),
            admin: s.admin.clone()
        }
        .to_xdr(&s.env, &s.id)]
    );
    assert!(s.vault.has_role(&Role::Pauser, &account));
    assert!(!s.vault.has_role(&Role::Operator, &account)); // roles are independent
    s.vault.grant_role(&Role::Pauser, &account);
    assert_eq!(vault_events(&s), []);
    s.vault.revoke_role(&Role::Pauser, &account);
    assert_eq!(
        vault_events(&s),
        [RoleRevoked {
            role: Role::Pauser,
            account: account.clone(),
            admin: s.admin.clone()
        }
        .to_xdr(&s.env, &s.id)]
    );
    assert!(!s.vault.has_role(&Role::Pauser, &account));
    s.vault.revoke_role(&Role::Pauser, &account);
    assert_eq!(vault_events(&s), []);
}

#[test]
fn role_entries_get_a_long_ttl() {
    let s = setup();
    let ttl = s.env.as_contract(&s.id, || {
        s.env
            .storage()
            .persistent()
            .get_ttl(&DataKey::Member(Role::Operator, s.operator.clone()))
    });
    assert!(ttl >= TTL_EXTEND_TO - 1);
}

// ---- operator auth and withdraw ---------------------------------------------------------------

#[test]
fn operator_withdraws_with_its_own_authorization() {
    let s = setup();
    let to = Address::generate(&s.env);
    s.vault.withdraw(&s.operator, &s.token, MuxedAddress::from(&to), &400);
    expect_auth(
        &s,
        &s.operator,
        "withdraw",
        (s.operator.clone(), s.token.clone(), MuxedAddress::from(&to), 400_i128).into_val(&s.env),
    );
    assert_eq!(token_balance(&s, &to), 400);
    assert_eq!(s.vault.balance(&s.token), START_BALANCE - 400);
}

#[test]
fn unauthorized_withdrawal_is_rejected() {
    let s = setup();
    let to = MuxedAddress::from(Address::generate(&s.env));
    // Authenticated, but not an operator: the admin and the pauser included.
    for caller in [Address::generate(&s.env), s.admin.clone(), s.pauser.clone()] {
        assert_eq!(
            s.vault.try_withdraw(&caller, &s.token, &to, &1),
            Err(Ok(VaultError::Unauthorized))
        );
    }
    // An operator whose signature is missing.
    let strict = strict_setup();
    let to = MuxedAddress::from(Address::generate(&strict.env));
    let impostor = Address::generate(&strict.env);
    authorize(
        &strict,
        &impostor,
        "withdraw",
        (strict.operator.clone(), strict.token.clone(), to.clone(), 1_i128).into_val(&strict.env),
    );
    assert!(
        strict
            .vault
            .try_withdraw(&strict.operator, &strict.token, &to, &1)
            .is_err()
    );
    assert_eq!(strict.vault.balance(&strict.token), START_BALANCE);
}

#[test]
fn revoked_operator_can_no_longer_withdraw() {
    let s = setup();
    s.vault.revoke_role(&Role::Operator, &s.operator);
    let to = MuxedAddress::from(Address::generate(&s.env));
    assert_eq!(
        s.vault.try_withdraw(&s.operator, &s.token, &to, &1),
        Err(Ok(VaultError::Unauthorized))
    );
}

#[test]
fn unsupported_token_is_rejected() {
    let s = setup();
    let other = s
        .env
        .register_stellar_asset_contract_v2(Address::generate(&s.env))
        .address();
    StellarAssetClient::new(&s.env, &other).mint(&s.id, &500);
    let to = MuxedAddress::from(Address::generate(&s.env));
    assert_eq!(
        s.vault.try_withdraw(&s.operator, &other, &to, &1),
        Err(Ok(VaultError::TokenNotAllowed))
    );
    s.vault.set_token_allowed(&s.token, &false);
    assert_eq!(
        s.vault.try_withdraw(&s.operator, &s.token, &to, &1),
        Err(Ok(VaultError::TokenNotAllowed))
    );
}

#[test]
fn zero_and_negative_amounts_are_rejected() {
    let s = setup();
    let to = MuxedAddress::from(Address::generate(&s.env));
    for amount in [0, -1, -400, i128::MIN] {
        assert_eq!(
            s.vault.try_withdraw(&s.operator, &s.token, &to, &amount),
            Err(Ok(VaultError::NonPositiveAmount))
        );
    }
    assert_eq!(s.vault.balance(&s.token), START_BALANCE);
}

#[test]
fn more_than_the_balance_fails_and_moves_nothing() {
    let s = setup();
    let to = Address::generate(&s.env);
    assert!(
        s.vault
            .try_withdraw(&s.operator, &s.token, MuxedAddress::from(&to), &(START_BALANCE + 1))
            .is_err()
    );
    assert_eq!(s.vault.balance(&s.token), START_BALANCE);
    assert_eq!(token_balance(&s, &to), 0);
}

#[test]
fn withdrawal_to_the_vault_itself_is_rejected() {
    let s = setup();
    let own_w = MuxedAddress::new(s.id.clone(), 42); // the vault's own W… address
    assert_eq!(
        s.vault.try_withdraw(&s.operator, &s.token, &own_w, &1),
        Err(Ok(VaultError::RecipientIsVault))
    );
    let own = MuxedAddress::from(&s.id);
    assert_eq!(
        s.vault.try_withdraw(&s.operator, &s.token, &own, &1),
        Err(Ok(VaultError::RecipientIsVault))
    );
}

#[test]
fn checks_run_in_the_documented_order() {
    let s = setup();
    let other = Address::generate(&s.env);
    let to = MuxedAddress::from(Address::generate(&s.env));
    s.vault.pause(&s.pauser);
    // Role before pause, pause before token, token before amount.
    assert_eq!(
        s.vault.try_withdraw(&other, &other, &to, &0),
        Err(Ok(VaultError::Unauthorized))
    );
    assert_eq!(
        s.vault.try_withdraw(&s.operator, &other, &to, &0),
        Err(Ok(VaultError::Paused))
    );
    s.vault.unpause();
    assert_eq!(
        s.vault.try_withdraw(&s.operator, &other, &to, &0),
        Err(Ok(VaultError::TokenNotAllowed))
    );
    assert_eq!(
        s.vault.try_withdraw(&s.operator, &s.token, &to, &0),
        Err(Ok(VaultError::NonPositiveAmount))
    );
}

// ---- recipients: C, G, M and W -----------------------------------------------------------------

#[test]
fn transfers_to_c_g_m_and_w_recipients() {
    let s = setup();
    let contract = Address::generate(&s.env); // C…
    let muxed_account = MuxedAddress::generate(&s.env); // M… (base G…)
    let account = muxed_account.address(); // G…
    let muxed_contract = MuxedAddress::new(contract.clone(), 1_001); // W… (base C…)
    let cases: [(MuxedAddress, Address, Option<u64>, i128); 4] = [
        (MuxedAddress::from(&contract), contract.clone(), None, 10),
        (MuxedAddress::from(&account), account.clone(), None, 20),
        (muxed_account.clone(), account.clone(), muxed_account.id(), 30),
        (muxed_contract.clone(), contract.clone(), Some(1_001), 40),
    ];
    // An account (G…) holds a classic asset only through a trustline; contracts need none.
    open_trustline(&s.env, &s.token, &account);
    for (to, base, id, amount) in cases {
        let before = token_balance(&s, &base);
        s.vault.withdraw(&s.operator, &s.token, &to, &amount);
        assert_eq!(
            vault_events(&s),
            [Withdraw {
                operator: s.operator.clone(),
                token: s.token.clone(),
                to: base.clone(),
                to_muxed_id: id,
                amount
            }
            .to_xdr(&s.env, &s.id)]
        );
        assert_eq!(
            token_balance(&s, &base),
            before + amount,
            "the base address is credited"
        );
    }
    assert_eq!(s.vault.balance(&s.token), START_BALANCE - 100);
    assert!(muxed_account.id().is_some());
}

// ---- pause -------------------------------------------------------------------------------------

#[test]
fn pause_blocks_withdraw_and_only_the_admin_unpauses() {
    let s = setup();
    let to = MuxedAddress::from(Address::generate(&s.env));
    s.vault.pause(&s.pauser);
    expect_auth(&s, &s.pauser, "pause", (s.pauser.clone(),).into_val(&s.env));
    assert_eq!(
        vault_events(&s),
        [VaultPaused { by: s.pauser.clone() }.to_xdr(&s.env, &s.id)]
    );
    assert!(s.vault.is_paused());
    assert_eq!(
        s.vault.try_withdraw(&s.operator, &s.token, &to, &1),
        Err(Ok(VaultError::Paused))
    );

    s.vault.unpause();
    expect_auth(&s, &s.admin, "unpause", vec![&s.env]);
    assert_eq!(
        vault_events(&s),
        [VaultUnpaused { by: s.admin.clone() }.to_xdr(&s.env, &s.id)]
    );
    s.vault.withdraw(&s.operator, &s.token, &to, &1);
}

#[test]
fn the_admin_can_pause_and_others_cannot() {
    let s = setup();
    s.vault.pause(&s.admin);
    assert!(s.vault.is_paused());
    s.vault.unpause();
    for caller in [Address::generate(&s.env), s.operator.clone()] {
        assert_eq!(s.vault.try_pause(&caller), Err(Ok(VaultError::Unauthorized)));
    }
    assert!(!s.vault.is_paused());
}

#[test]
fn a_pauser_cannot_unpause() {
    let s = strict_setup();
    authorize(&s, &s.pauser, "pause", (s.pauser.clone(),).into_val(&s.env));
    s.vault.pause(&s.pauser);
    authorize(&s, &s.pauser, "unpause", vec![&s.env]);
    assert!(s.vault.try_unpause().is_err());
    assert!(s.vault.is_paused());
}

#[test]
fn pausing_twice_or_unpausing_twice_changes_nothing() {
    let s = setup();
    s.vault.pause(&s.pauser);
    s.vault.pause(&s.pauser);
    assert_eq!(vault_events(&s), []);
    s.vault.unpause();
    s.vault.unpause();
    assert_eq!(vault_events(&s), []);
    assert!(!s.vault.is_paused());
}

// ---- allow-list --------------------------------------------------------------------------------

#[test]
fn allow_list_changes_emit_events_only_on_change() {
    let s = setup();
    let token = Address::generate(&s.env);
    s.vault.set_token_allowed(&token, &true);
    assert_eq!(
        vault_events(&s),
        [TokenAllowed {
            token: token.clone(),
            allowed: true,
            admin: s.admin.clone()
        }
        .to_xdr(&s.env, &s.id)]
    );
    assert!(s.vault.is_token_allowed(&token));
    s.vault.set_token_allowed(&token, &true);
    assert_eq!(vault_events(&s), []);
    s.vault.set_token_allowed(&token, &false);
    assert_eq!(
        vault_events(&s),
        [TokenAllowed {
            token: token.clone(),
            allowed: false,
            admin: s.admin.clone()
        }
        .to_xdr(&s.env, &s.id)]
    );
    assert!(!s.vault.is_token_allowed(&token));
}

// ---- balance -----------------------------------------------------------------------------------

#[test]
fn balance_reads_the_token_contract() {
    let s = setup();
    assert_eq!(s.vault.balance(&s.token), START_BALANCE);
    StellarAssetClient::new(&s.env, &s.token).mint(&s.id, &5);
    assert_eq!(s.vault.balance(&s.token), START_BALANCE + 5);
    let other = s
        .env
        .register_stellar_asset_contract_v2(Address::generate(&s.env))
        .address();
    assert_eq!(s.vault.balance(&other), 0); // works for any token, allow-listed or not
}

// ---- two-step admin transfer -------------------------------------------------------------------

#[test]
fn admin_transfer_takes_two_steps() {
    let s = setup();
    let next = Address::generate(&s.env);
    s.vault.transfer_admin(&next);
    expect_auth(&s, &s.admin, "transfer_admin", (next.clone(),).into_val(&s.env));
    assert_eq!(
        vault_events(&s),
        [AdminTransferStarted {
            admin: s.admin.clone(),
            pending: next.clone()
        }
        .to_xdr(&s.env, &s.id)]
    );
    assert_eq!(s.vault.admin(), s.admin, "nothing changes before acceptance");
    assert_eq!(s.vault.pending_admin(), Some(next.clone()));

    s.vault.accept_admin();
    expect_auth(&s, &next, "accept_admin", vec![&s.env]);
    assert_eq!(
        vault_events(&s),
        [AdminTransferred {
            previous: s.admin.clone(),
            new_admin: next.clone()
        }
        .to_xdr(&s.env, &s.id)]
    );
    assert_eq!(s.vault.admin(), next);
    assert_eq!(s.vault.pending_admin(), None);
}

#[test]
fn the_old_admin_loses_its_powers_after_the_transfer() {
    let s = setup();
    let next = Address::generate(&s.env);
    s.vault.transfer_admin(&next);
    s.vault.accept_admin();
    s.env.set_auths(&[]);
    let account = Address::generate(&s.env);
    authorize(
        &s,
        &s.admin,
        "grant_role",
        (Role::Operator, account.clone()).into_val(&s.env),
    );
    assert!(s.vault.try_grant_role(&Role::Operator, &account).is_err());
    authorize(
        &s,
        &next,
        "grant_role",
        (Role::Operator, account.clone()).into_val(&s.env),
    );
    s.vault.grant_role(&Role::Operator, &account);
    assert!(s.vault.has_role(&Role::Operator, &account));
}

#[test]
fn only_the_proposed_admin_can_accept() {
    let s = strict_setup();
    let next = Address::generate(&s.env);
    authorize(&s, &s.admin, "transfer_admin", (next.clone(),).into_val(&s.env));
    s.vault.transfer_admin(&next);
    let attacker = Address::generate(&s.env);
    authorize(&s, &attacker, "accept_admin", vec![&s.env]);
    assert!(s.vault.try_accept_admin().is_err());
    authorize(&s, &s.admin, "accept_admin", vec![&s.env]); // not even the current admin
    assert!(s.vault.try_accept_admin().is_err());
    assert_eq!(s.vault.admin(), s.admin);
}

#[test]
fn accept_or_cancel_without_a_proposal_fails() {
    let s = setup();
    assert_eq!(s.vault.try_accept_admin(), Err(Ok(VaultError::NoPendingAdmin)));
    assert_eq!(s.vault.try_cancel_admin_transfer(), Err(Ok(VaultError::NoPendingAdmin)));
}

#[test]
fn a_proposal_can_be_cancelled_or_replaced() {
    let s = setup();
    let first = Address::generate(&s.env);
    let second = Address::generate(&s.env);
    s.vault.transfer_admin(&first);
    s.vault.transfer_admin(&second);
    assert_eq!(s.vault.pending_admin(), Some(second.clone()));
    s.vault.cancel_admin_transfer();
    expect_auth(&s, &s.admin, "cancel_admin_transfer", vec![&s.env]);
    assert_eq!(
        vault_events(&s),
        [AdminTransferCancelled {
            admin: s.admin.clone(),
            pending: second
        }
        .to_xdr(&s.env, &s.id)]
    );
    assert_eq!(s.vault.pending_admin(), None);
    assert_eq!(s.vault.try_accept_admin(), Err(Ok(VaultError::NoPendingAdmin)));
}

#[test]
fn transferring_to_the_current_admin_is_refused() {
    let s = setup();
    assert_eq!(
        s.vault.try_transfer_admin(&s.admin),
        Err(Ok(VaultError::AdminUnchanged))
    );
}

// ---- upgrade -----------------------------------------------------------------------------------

/// The fixture Wasm (VERSION = 2), built by `pnpm contracts:test` before the tests run.
fn fixture_wasm() -> std::vec::Vec<u8> {
    let path =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../target/upgrade-test-fixture/centrava_vault.wasm");
    std::fs::read(&path).unwrap_or_else(|_| {
        panic!(
            "missing {}: run `pnpm contracts:test` (it builds the upgrade fixture first)",
            path.display()
        )
    })
}

#[test]
fn admin_upgrades_and_state_is_kept() {
    let s = setup();
    let hash = s.env.deployer().upload_contract_wasm(fixture_wasm().as_slice());
    s.vault.upgrade(&hash);
    expect_auth(&s, &s.admin, "upgrade", (hash.clone(),).into_val(&s.env));
    assert_eq!(
        vault_events(&s),
        [Upgraded {
            admin: s.admin.clone(),
            new_wasm_hash: hash
        }
        .to_xdr(&s.env, &s.id)]
    );
    assert_eq!(s.vault.version(), 2, "the new code runs");
    assert_eq!(s.vault.admin(), s.admin);
    assert!(s.vault.has_role(&Role::Operator, &s.operator));
    assert!(s.vault.is_token_allowed(&s.token));
    assert_eq!(s.vault.balance(&s.token), START_BALANCE);
}

// ---- MuxedAddress never stored -----------------------------------------------------------------

fn contains_muxed(value: &ScVal) -> bool {
    match value {
        ScVal::Address(ScAddress::MuxedAccount(_) | ScAddress::MuxedContract(_)) => true,
        ScVal::Vec(Some(items)) => items.iter().any(contains_muxed),
        ScVal::Map(Some(entries)) => entries.iter().any(|e| contains_muxed(&e.key) || contains_muxed(&e.val)),
        ScVal::ContractInstance(instance) => instance
            .storage
            .as_ref()
            .is_some_and(|m| m.iter().any(|e| contains_muxed(&e.key) || contains_muxed(&e.val))),
        _ => false,
    }
}

#[test]
fn muxed_addresses_are_never_stored() {
    let s = setup();
    let muxed_account = MuxedAddress::generate(&s.env);
    let muxed_contract = MuxedAddress::new(Address::generate(&s.env), 7);
    open_trustline(&s.env, &s.token, &muxed_account.address());
    s.vault.withdraw(&s.operator, &s.token, &muxed_account, &5);
    s.vault.withdraw(&s.operator, &s.token, &muxed_contract, &5);
    s.vault.transfer_admin(&Address::generate(&s.env));
    s.vault.pause(&s.pauser);

    let stored: std::vec::Vec<ScVal> = s.env.as_contract(&s.id, || {
        let mut out = std::vec::Vec::new();
        for map in [
            s.env.storage().instance().all(),
            s.env.storage().persistent().all(),
            s.env.storage().temporary().all(),
        ] {
            for (key, value) in map.iter() {
                out.push(ScVal::try_from_val(&s.env, &key).unwrap());
                out.push(ScVal::try_from_val(&s.env, &value).unwrap());
            }
        }
        out
    });
    assert!(stored.len() >= 6, "the scan must see the vault's entries");
    assert!(!stored.iter().any(contains_muxed));
    // The scanner itself works:
    let muxed_val: Val = muxed_contract.into_val(&s.env);
    assert!(contains_muxed(&ScVal::try_from_val(&s.env, &muxed_val).unwrap()));
}

// ---- TTL ---------------------------------------------------------------------------------------

#[test]
fn state_changing_calls_extend_the_instance_ttl() {
    use soroban_sdk::testutils::Ledger as _;
    let s = setup();
    s.env.ledger().with_mut(|l| l.sequence_number += TTL_EXTEND_TO - 500);
    assert!(s.env.deployer().get_contract_instance_ttl(&s.id) < 1_000);
    s.vault.pause(&s.pauser);
    assert!(s.env.deployer().get_contract_instance_ttl(&s.id) >= TTL_EXTEND_TO - 1);
    let instance_ttl = s.env.as_contract(&s.id, || s.env.storage().instance().get_ttl());
    assert!(instance_ttl >= TTL_EXTEND_TO - 1);
}
