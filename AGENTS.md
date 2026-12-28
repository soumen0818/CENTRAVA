# AGENTS.md: how to run and check this repository

Centrava matches deposits on Stellar to customers, keeps a double-entry ledger, and compares it with the blockchain.
What it is and for whom: [README.md](README.md). Rules for changing the code: [CLAUDE.md](CLAUDE.md).

## Run the demo

Needs Node.js 26.15, pnpm 12.29.0 (`npm install -g pnpm@12.29.0`; Corepack cannot run it) and Docker. No environment
variables to set.

```bash
pnpm install
pnpm demo        # public Stellar testnet; ready when it prints the steps to follow
```

- Website and dashboard: http://localhost:3000 · API: http://localhost:4000/v1/reference
- The link that confirms an email address is printed in the terminal.
- Vault on the testnet: `CBR2UPRHU5NAOYNSJGY32MC5TRKCOGDN26I6ZN2ZYF77EMV7DWFJYHOW`
- `pnpm demo --reset` deletes the demo's database.

## Check the code

```bash
pnpm build && pnpm check     # lint, types and 1,500 unit tests
pnpm test:integration        # needs Docker
pnpm contracts:test          # needs Rust and the Stellar CLI 30.0.1
```

## Check the evidence

- On the public testnet, with every transaction: [docs/research/testnet-deployment.md](docs/research/testnet-deployment.md)
- Every promise with its test: [docs/product/mvp-acceptance.md](docs/product/mvp-acceptance.md)
- What is not finished: [README.md](README.md#what-is-not-finished)
