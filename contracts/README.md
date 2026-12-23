# Contracts

Soroban smart contracts that Centrava publishes as templates. Businesses deploy them with their
own keys; Centrava never holds a role in them (ADR-0003).

| Contract | What it is | Status |
|---|---|---|
| [centrava-vault](centrava-vault/README.md) | business-owned vault that receives W… deposits and lets operators withdraw under roles, an allow-list and pause | testnet only, **unaudited** |

Toolchain: Rust pinned in `rust-toolchain.toml`, `soroban-sdk = "=30.0.0"`, stellar-cli ≥ 30.0.1.
Commands (from the repository root): `pnpm contracts:lint`, `pnpm contracts:build`,
`pnpm contracts:test`, `scripts/contracts.sh verify` (reproducible build against the published hash),
`pnpm stellar:deploy-vault` (checked deployment). CI runs lint, build, test and verify in the
"Contracts (Rust)" job.

## Licence

Apache-2.0 ([LICENSE](LICENSE), ADR-0013): you may deploy and adapt the vault in your own systems.
