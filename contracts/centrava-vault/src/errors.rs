use soroban_sdk::contracterror;

/// Every way a vault call can be refused. Codes are stable: clients and Centrava match on them.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum VaultError {
    /// The caller authenticated, but does not hold the role this call needs.
    Unauthorized = 1,
    /// Withdrawals are paused.
    Paused = 2,
    /// The token is not on the vault's allow-list.
    TokenNotAllowed = 3,
    /// Amounts must be greater than zero.
    NonPositiveAmount = 4,
    /// `accept_admin` or `cancel_admin_transfer` was called with no transfer in progress.
    NoPendingAdmin = 5,
    /// A withdrawal to the vault itself would move nothing.
    RecipientIsVault = 6,
    /// `transfer_admin` to the address that is already admin.
    AdminUnchanged = 7,
}
