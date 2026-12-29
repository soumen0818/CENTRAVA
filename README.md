<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/brand/centrava-logo-color-on-dark.svg">
  <img src="apps/web/public/brand/centrava-logo-color.svg" alt="Centrava" height="56">
</picture>

### Know whose deposit it is. Prove that every balance is right.

Open-source deposit infrastructure for [Stellar](https://stellar.org): one address per customer,
an exact double-entry ledger, signed webhooks, and proof that the books match the blockchain.

[![CI](https://github.com/soumen0818/CENTRAVA/actions/workflows/ci.yml/badge.svg)](https://github.com/soumen0818/CENTRAVA/actions/workflows/ci.yml)
[![Nightly](https://github.com/soumen0818/CENTRAVA/actions/workflows/nightly.yml/badge.svg)](https://github.com/soumen0818/CENTRAVA/actions/workflows/nightly.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/platform-AGPL--3.0-0b5c61)](LICENSE)
[![License: Apache-2.0](https://img.shields.io/badge/SDK_%26_contract-Apache--2.0-0b5c61)](packages/sdk/LICENSE)
![Network: Stellar testnet](https://img.shields.io/badge/network-Stellar_testnet-b45309)

[**Website**](https://soumen0818.github.io/CENTRAVA/) · [**Watch the demo**](https://drive.google.com/file/d/1iyWO2oMWtwBARFFpytccZR7Vd7U6IkXp/view?usp=sharing) · [Why Stellar](#why-stellar) · [Contract on testnet](#smart-contract) · [How to run](#how-to-run) · [Screenshots](#screenshots) · [How it works](#how-it-works)

<a href="https://drive.google.com/file/d/1iyWO2oMWtwBARFFpytccZR7Vd7U6IkXp/view?usp=sharing"><img src="docs/media/demo-preview.webp" alt="Scenes of the demo: a customer gets an address, a deposit is credited, a fake token is refused, the books are compared with the blockchain" width="860"></a>

*Above: a preview. The [full film](https://drive.google.com/file/d/1iyWO2oMWtwBARFFpytccZR7Vd7U6IkXp/view?usp=sharing) (3 min 13 s, with music; also as a [download](docs/media/centrava-demo.mp4?raw=true)) shows everything: sign-up to a credited deposit, a fake token, a reconciliation and a crash.
Filmed on the real system, with real transactions on a private Stellar network.*

</div>

> [!IMPORTANT]
> **Testnet only, in early development.** What this page describes works and has
> [evidence behind it](docs/product/mvp-acceptance.md). The [website](https://soumen0818.github.io/CENTRAVA/) and its
> [documentation](https://soumen0818.github.io/CENTRAVA/docs/) are online; sign-up and the dashboard are not hosted yet, so [run them yourself](#how-to-run).
> Not audited, and not for real money. Centrava never holds funds, nor keys that could move them.

## Contents

[How to run](#how-to-run) · [The problem](#the-problem) · [Who it is for](#who-it-is-for) · [The solution](#the-solution) · [Why Stellar](#why-stellar) · [Screenshots](#screenshots) · [How it works](#how-it-works) · [Smart contract](#smart-contract) · [Why you can trust the numbers](#why-you-can-trust-the-numbers) · [Architecture](#architecture) · [API and SDK](#api-and-sdk) · [Security](#security) · [Roadmap](#roadmap) · [Repository](#repository) · [Documentation](#documentation) · [Contributing](#contributing) · [License](#license)

## How to run

You need [Node.js](https://nodejs.org) 26.15, pnpm (`npm install -g pnpm@12.29.0`) and Docker. No Rust, no Stellar
CLI, no wallet, no account anywhere.

```bash
git clone https://github.com/soumen0818/CENTRAVA.git centrava && cd centrava
pnpm install
pnpm demo
```

**`pnpm demo` is the one command.** It writes the settings, starts PostgreSQL in Docker, creates the tables, connects
to the **public Stellar testnet** and starts every part. When it is ready, it prints these steps:

1. Open http://localhost:3000/sign-up and create an account. No email is sent: the link to confirm the address
   appears in the terminal.
2. Sign in and name your organization. A setup guide opens.
3. Paste our vault on the testnet as the vault address, tick **XLM**, and choose **Add vault**:
   ```
   CBR2UPRHU5NAOYNSJGY32MC5TRKCOGDN26I6ZN2ZYF77EMV7DWFJYHOW
   ```
4. Choose **Create customer and address**, then **Send test deposit**. Centrava creates a new testnet account and pays
   1 XLM from it to your customer's own `W…` address. After 10 to 15 seconds it is **Credited**.
5. Choose **Go to overview**, then open the deposit: its history, the two sides of the ledger entry, and a link to the
   transaction on stellar.expert.

**Good to try next:** run a reconciliation. It reports a **discrepancy, and that is correct**: this vault held money
before you added it, and Centrava names the exact difference. Other people may use the same vault, so a payment
that is not from your customers shows up as *unmatched*. A vault belongs to one organization
per installation; to start again with a new account, use `pnpm demo --reset`. For books that match, [deploy your own vault](#deploy-your-own).

| | |
|---|---|
| **Environment variables** | None to set. `pnpm demo` writes `.env` with random local secrets; [`.env.example`](.env.example) explains each one |
| **Ports** | 3000, 3001, 4000, 4100, 4200 and 9464 must be free. The command says so when one is not |
| **Stop, start again** | Ctrl+C, then `pnpm demo`. Your data stays |
| **Delete everything** | `pnpm demo --reset`, then delete `.env` |
| **Tested on** | Linux, from a fresh clone, on 28 December 2026, with Node.js 26.15; the demo also ran with 24.5 and 22.24, where pnpm shows a warning. On Windows, use WSL |
| **pnpm does not start** | Corepack cannot run pnpm 12: `corepack disable pnpm`, then `npm install -g pnpm@12.29.0` |

Something does not work? [Troubleshooting](docs/engineering/local-development.md#8-troubleshooting).

## The problem

A company lets 10,000 customers deposit USDC on Stellar. All the money lands in one place, and for every
payment the company must answer:

- **Whose money is this?** Which of the 10,000 customers sent it?
- **Did we count it already?** A program that crashes and restarts must never credit it twice.
- **Is it real?** Anyone can create a token and call it USDC.
- **Do the numbers match?** What we owe our customers must equal what we hold on the blockchain.
- **What about mistakes?** Someone has to find them, fix them, and leave a trail.

Most businesses that accept such payments build this themselves. It is easy to build badly: the result is
double credits, lost deposits and support tickets.

## Who it is for

| Who | Their day without Centrava | With it |
|---|---|---|
| **Apps and wallets** that hold balances for users | Weeks spent on watching the chain, crediting once, and recovering from crashes | An address per user, and a webhook when money arrives |
| **Payment companies** that take USDC on Stellar | Support searches by hand for payments without a memo | Every payment has an owner, or waits in a list for a person |
| **Exchanges and brokers** | Books and blockchain are compared in a spreadsheet, at the end of the month | A comparison to the last unit, whenever they want |
| **Shops and platforms** with many paying customers | "I paid, where is my order?" | Proof for each payment, down to the transaction |

They would use it because it fits next to what they have: they keep their keys and their app, run Centrava on their
own server, and connect it with an API key and a webhook. We have no customers yet; talking to the first ones is the
next step after the testnet release.

## The solution

| | What Centrava does | What that means |
|---|---|---|
| **1** | **Gives each customer an address** | One vault, one `W…` address per customer. The customer's number is inside the address, so nobody can forget a memo |
| **2** | **Finds every payment** | It reads the network without gaps, also after a crash |
| **3** | **Refuses fake tokens** | It trusts the contract behind a token, never its name |
| **4** | **Keeps exact books** | A double-entry ledger that cannot be edited, in whole units and without rounding |
| **5** | **Tells your software** | Signed webhooks with retries, a REST API and a TypeScript SDK |
| **6** | **Proves the balance** | It compares the ledger with the blockchain and names every difference |
| **7** | **Asks a person when unsure** | A payment it cannot match waits in a suspense account. Centrava never guesses |

**What makes it different**

- **Your keys stay yours.** You deploy and own the vault. Centrava only watches and records. If Centrava were
  broken into, the attacker could not move your funds.
- **It is built around Stellar**, not adapted to it: see [Why Stellar](#why-stellar).
- **Reconciliation is part of the product**, not a spreadsheet at the end of the month.

## Why Stellar

Stellar is made for payments: real currencies such as USDC and EURC live on it, a ledger closes about every
five seconds, and a payment costs a fraction of a cent. That is why businesses want to take deposits there.
Knowing **who** paid is the hard part.

### The pain, before

| The usual way | What goes wrong |
|---|---|
| **One account for everybody, plus a memo** | Customers forget the memo or mistype it. The money arrives, but nobody knows whose it is, and support has to search by hand |
| **One account for each customer** | Every account locks a minimum balance in XLM, has a key to protect, and must be emptied into the main account, again and again |
| **One contract for each customer** | Every customer costs a deployment and storage rent |

### What changed, and what we built on it

In November 2026, Protocol 30 brought **contract addresses that carry a number** (`W…`,
[CAP-84](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0084.md)). One smart contract can now
receive for any number of customers, each with an address of their own. The network gives you the address and the
event. Everything after that, **matching, books, proof and mistakes**, is still up to each business. That is the
gap Centrava fills, as open source.

```mermaid
flowchart LR
    A["Customer 1<br/>W…address 1"] --> V
    B["Customer 2<br/>W…address 2"] --> V
    C["Customer 3<br/>W…address 3"] --> V
    V[("One vault<br/>owned by the business")] -- "event: amount + customer number" --> X["Centrava<br/>whose, how much, proven"]
```

### How Centrava uses the Stellar ecosystem

| Part of Stellar | What we use it for | Where |
|---|---|---|
| **Muxed contract addresses** (CAP-84) | One deposit address per customer, all paying into one vault | [`strkey`](packages/stellar/src/strkey), [`routing`](packages/stellar/src/routing) |
| **Unified events** (CAP-67) | One format for every token movement, with the customer's number inside. One reader understands them all | [`events`](packages/stellar/src/events) |
| **Soroban smart contracts** | The vault: roles, pause, accepted tokens, two-step change of owner | [`contracts/centrava-vault`](contracts/centrava-vault) |
| **Stellar Asset Contracts** | USDC, EURC and XLM work without a token contract of ours. The contract ID of an asset can be calculated, and that is how we recognise a fake | [`assets`](packages/stellar/src/assets) |
| **Stellar RPC and JavaScript SDK** | Reads events without gaps, and the vault's balance for the comparison with the books | [`apps/indexer`](apps/indexer), [`apps/worker`](apps/worker) |
| **Finality in one ledger** | A closed ledger is not undone, so a deposit is credited at once: no "wait for 12 confirmations" | [how deposits are processed](docs/architecture/indexer-and-processing.md) |
| **Friendbot and the testnet** | The "Send test deposit" button makes a real payment with play money | [`apps/api`](apps/api) |
| **Stellar CLI and Quickstart** | Reproducible contract builds, deployment with your own key, and a private network for development and tests | [`scripts`](scripts), [`infra`](infra) |

**What it costs,** from [our own testnet transactions](docs/research/testnet-deployment.md): a customer's deposit
0.00065 XLM, a withdrawal 0.0008 XLM, deploying the vault 0.012 XLM. The first payment ever into a new vault costs
0.015 XLM, because it creates the vault's balance. A new customer costs **nothing** on the network: their address
is only calculated.

**What the ecosystem gets back:** an openly licensed (Apache-2.0) library for `W…` addresses and token events, a
tested vault contract to start from, and a public record of what we [checked on the network](docs/research/verification-log.md)
about these new features.

## Screenshots

**The overview:** what came in, whether the books match, and what needs a person.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/desktop-overview-dark.webp">
  <img src="docs/media/desktop-overview.webp" alt="Overview page with the credited total, a chart, the last reconciliation and three open exceptions">
</picture>

| Every payment, and whose it is | One deposit, with its evidence and ledger entry |
|---|---|
| <img src="docs/media/desktop-deposits.webp" alt="List of deposits with customer, amount, status and transaction"> | <img src="docs/media/desktop-deposit.webp" alt="A deposit with its history, its customer and the two sides of its ledger entry"> |
| **A difference, found to the last unit** | **What a person has to look at** |
| <img src="docs/media/desktop-reconciliation.webp" alt="A reconciliation that found 7 XLM more on the network than in the ledger"> | <img src="docs/media/desktop-exceptions.webp" alt="Queue of exceptions: a difference, a fake token and an unmatched deposit"> |
| **A customer and their address** | **Signed webhooks, with a log of every delivery** |
| <img src="docs/media/desktop-customer.webp" alt="A customer with balance, deposit address and deposits"> | <img src="docs/media/desktop-webhook.webp" alt="A webhook endpoint with its delivery log"> |
| **The website** | **A quick start that ticks itself** |
| <img src="docs/media/desktop-landing.webp" alt="The public website of Centrava"> | <img src="docs/media/desktop-quick-start.webp" alt="Quick start for developers with completed steps"> |

### On a phone

Every page works on a small screen, in light and dark.

<img src="docs/media/phones-light.webp" alt="Four phone screens in light: website, overview, deposits, one deposit">

<img src="docs/media/phones-dark.webp" alt="Four phone screens in dark: overview, customer, exceptions, reconciliation">

## How it works

```mermaid
sequenceDiagram
    autonumber
    participant C as Customer
    participant S as Stellar
    participant I as Centrava indexer
    participant L as Ledger (PostgreSQL)
    participant B as Your business
    B->>L: create customer and deposit address (API or dashboard)
    C->>S: pays 125 XLM to their W… address
    S-->>I: transfer event with the customer's number
    I->>L: store the raw event and the position, together
    I->>I: real token? known vault? which customer?
    I->>L: deposit + ledger entry, exactly once
    L-->>B: signed webhook: deposit.credited
    B->>L: run a reconciliation
    L-->>B: ledger 125 XLM = blockchain 125 XLM
```

<details>
<summary><strong>The words used here, in plain language</strong></summary>

| Term | Plain meaning |
|---|---|
| **Vault** | A small smart contract that the business owns. It holds all deposits |
| **W address** | The vault's address plus a customer number, written as one string |
| **Routing ID** | That customer number. It is random and 63 bits long, so a typo almost never hits another customer |
| **SAC** | Stellar Asset Contract: the official contract form of a token such as USDC |
| **Double-entry ledger** | Every movement is written twice, where it came from and where it went, so the books always balance |
| **Suspense** | The account for money that is not matched to a customer yet |
| **Reconciliation** | Proving that the ledger equals what the blockchain says the vault holds |

More in the [glossary](docs/product/glossary.md) and in [concepts explained](docs/learning/concepts-explained.md).

</details>

## Smart contract

The [vault](contracts/centrava-vault/README.md) is a Soroban contract in Rust. Receiving needs no code of ours:
the token contract credits the vault directly. The contract controls how money **leaves**.

| Function | Who | What |
|---|---|---|
| `withdraw(operator, token, to, amount)` | operator | sends an accepted token out; refused while paused |
| `pause(caller)` / `unpause()` | pauser or admin / admin only | a stolen pauser key can stop withdrawals, never restart them |
| `grant_role` / `revoke_role` | admin | who may withdraw or pause |
| `set_token_allowed(token, allowed)` | admin | which tokens may be withdrawn |
| `transfer_admin` → `accept_admin` | admin, then the new admin | two steps, so a typo cannot lock you out |
| `upgrade(new_wasm_hash)` | admin | new code, same storage |
| `balance`, `is_paused`, `has_role`, … | anyone | views |

### Deployed on the Stellar testnet

| | |
|---|---|
| **Contract** | [`CBR2UPRHU5NAOYNSJGY32MC5TRKCOGDN26I6ZN2ZYF77EMV7DWFJYHOW`](https://stellar.expert/explorer/testnet/contract/CBR2UPRHU5NAOYNSJGY32MC5TRKCOGDN26I6ZN2ZYF77EMV7DWFJYHOW) |
| **Wasm SHA-256** | `9389174dc787fd2a0a0f88ec2f7795bb3a2488fc6c040474a80db61a2b6b2daf` (reproducible: your own build gives the same bytes) |
| **Token** | XLM, [`CDLZ…CYSC`](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC) |

| What happened (28 December 2026) | Transaction |
|---|---|
| Vault deployed | [`06cb9b26…c95386`](https://stellar.expert/explorer/testnet/tx/06cb9b2669152f52b4967b94b706af0d5d462d8301a7e01a7bea62ad1cc95386) |
| Customer 1 pays 125 XLM to their W address | [`57266f0b…0318ab`](https://stellar.expert/explorer/testnet/tx/57266f0b2df327fdbeb47ef81d1666660431c51db5236106024a4120c40318ab) |
| Customer 2 pays 480 XLM | [`a9d0b575…b0bbaa`](https://stellar.expert/explorer/testnet/tx/a9d0b575b45a07266f563b096ca4b35cc33e174ce01efebba84d575ea4b0bbaa) |
| Customer 3 pays 42.8 XLM | [`a90b33b0…435cce`](https://stellar.expert/explorer/testnet/tx/a90b33b0d288dc7e018baf4414fc2b2ea629e40a6e402001936f2ecd2f435cce) |
| 7 XLM arrive for a number that is no customer | [`15df534a…2bf812`](https://stellar.expert/explorer/testnet/tx/15df534ab38e7c5dc02f72f02a18f08f16ef6f723e9fe5d860ab670bb72bf812) |
| An attacker sends 50,000 fake "USDC" | [`fad1c0d7…70cb8b`](https://stellar.expert/explorer/testnet/tx/fad1c0d7c894334705da513e2d237a835901b2f22fc72d04ccaf4f61df70cb8b) |
| The business withdraws 150 XLM with its own key | [`f18f01bd…be7ce6`](https://stellar.expert/explorer/testnet/tx/f18f01bdf7fd1744d8ca5c42e6f2675be1692171c728775be66b6c2b80be7ce6) |
| Withdrawals paused (the next one was refused) | [`fecc3603…61b87a`](https://stellar.expert/explorer/testnet/tx/fecc360336ffaff64b73fb4ff4041e6102481f4faf0530f4f9ec9eff4761b87a) |
| Withdrawals allowed again | [`e36b293b…73fa55`](https://stellar.expert/explorer/testnet/tx/e36b293b97f63dddd0f2f3c5fb26d252f064e290b5c1dd322d173310e973fa55) |

125 + 480 + 42.8 + 7 − 150 = 504.8 XLM, and the contract's own `balance` said the same. After that, Centrava itself
watched this vault from a fresh installation and credited a new customer's payment 2.6 seconds after the ledger closed:
[`f388a77c…ba0cd0`](https://stellar.expert/explorer/testnet/tx/f388a77caa1c3740f6fa29db193f4e0b5422f7de3bd0c86928b6b4c57cba0cd0). All transactions with
their events: [testnet deployment](docs/research/testnet-deployment.md). Stellar resets the testnet from time
to time; these links then stop working.

### Deploy your own

Needs Rust and the [Stellar CLI](https://github.com/stellar/stellar-cli/releases) 30.0.1.

```bash
stellar keys generate my-admin --fund --network testnet
stellar keys generate my-operator --fund --network testnet
pnpm contracts:build
pnpm stellar:deploy-vault --network testnet --source my-admin --allow-asset native \
  --operator "$(stellar keys address my-operator)"
```

The script refuses a contract file whose hash is not the published one, refuses mainnet, and checks every
setting after the deployment. Paste the `C…` address it prints into the dashboard.

## Why you can trust the numbers

| Claim | Evidence |
|---|---|
| **A crash loses and repeats nothing** | The real indexer process is killed (`SIGKILL`) while payments arrive, and stopped at every step of its work. The books stay exact ([tests](docs/engineering/testing-strategy.md)) |
| **The ledger always balances** | PostgreSQL itself refuses an entry that does not add up to zero, and nobody can edit or delete one. Checked against thousands of random histories |
| **Fake tokens are refused** | Token contract IDs are derived, never typed in. The attack is tested on the network |
| **It is fast** | Public testnet, 122 payments: half credited within **1.7 s** of the ledger closing, 95 of 100 within **2.8 s** ([V99](docs/research/verification-log.md)) |
| **It handles volume** | With 50,000 customers and 100,000 past deposits: 95 of 100 payments credited within 2.1 s, on a simulated network |
| **One organization cannot see another** | Row-level security in the database, and a test over every API endpoint |
| **A newcomer can run it** | On an empty computer: under 9 minutes to the first credited deposit, plus reading time ([report](docs/research/fresh-developer-test.md)) |

**Tests:** 1,500 unit tests, more than 700 against a real PostgreSQL, 59 in a real browser (keyboard-only use and
WCAG 2.2 AA checks included), 30 and a property test for the contract, and tests against a private Stellar network.
CI runs them for every change; the long ones, such as failing networks and a fresh installation, run every night.
Every promise of the first version, with its test: [MVP acceptance](docs/product/mvp-acceptance.md).

## Architecture

```mermaid
flowchart TB
    subgraph Business["Business (customer of Centrava)"]
        APP[Business app / backend]
        VAULT[(Vault contract<br/>owned by the business)]
    end
    subgraph Stellar["Stellar network"]
        RPC[Stellar RPC]
    end
    subgraph Centrava
        IDX[Indexer<br/>detect · verify · attribute · record]
        API[REST API]
        WRK[Worker<br/>webhooks · reconciliation]
        WEB[Dashboard]
        DB[(PostgreSQL<br/>ledger · events · audit)]
    end
    VAULT -. events .-> RPC
    RPC --> IDX
    IDX --> DB
    API --> DB
    WRK --> DB
    WEB --> API
    WRK -- signed webhooks --> APP
    APP -- API calls --> API
```


| Part | Job |
|---|---|
| **Indexer** | Reads Stellar in two steps: store the raw events and the position together, then turn them into deposits and ledger entries, exactly once |
| **API** | REST `/v1` for customers, addresses, deposits, balances, ledger, exceptions, reconciliation and webhooks |
| **Worker** | Sends signed webhooks ([Standard Webhooks](https://www.standardwebhooks.com/)) with retries over about 27 hours, and runs reconciliations |
| **Dashboard** | Where people look up deposits, work on exceptions and manage keys and members |
| **PostgreSQL** | The only store: raw events, ledger, jobs. No Redis, no message broker |
| **Vault** | The contract above, owned by the business |

| Area | Built with |
|---|---|
| Smart contract | Rust, `soroban-sdk` 30.0.0 |
| Blockchain access | `@stellar/stellar-sdk` 17.5.0, Stellar RPC, Protocol 30 |
| Backend | TypeScript 6, NestJS 12, PostgreSQL 18, Drizzle ORM, pg-boss, Better Auth |
| Frontend | Next.js 16, React 19, Tailwind CSS 4, TanStack Query |
| API | OpenAPI generated from Zod schemas, RFC 9457 errors |
| Operations | Docker, Caddy, Prometheus, Grafana, Pino logs |
| Quality | Vitest, Playwright, Testcontainers, Biome, CodeQL, gitleaks |

Details: [architecture overview](docs/architecture/overview.md) · every technology and why:
[tech stack](docs/engineering/tech-stack.md) · [decision records](docs/decisions/index.md).

## Develop on it

The demo above uses the public testnet. For development, use a private network on your own computer: it is faster
and works offline. This also needs [Rust](https://rustup.rs), a C compiler and the
[Stellar CLI 30.0.1](https://github.com/stellar/stellar-cli/releases), because you deploy your own vault there.

```bash
pnpm install          # dependencies and git hooks
pnpm env:init         # writes .env with random local secrets
pnpm dev:infra        # PostgreSQL and a private Stellar network
pnpm db:migrate       # creates the tables
pnpm db:seed          # test assets and a demo organization
pnpm dev              # starts everything
```

If you ran the demo in the same folder, stop it and delete its `.env` first. The
[quick start](apps/docs/content/docs/quick-start.mdx) goes on from here: deploy a vault, add a customer, pay, and use
the API.

**On your own server:** one script sets up everything with HTTPS, backups, monitoring and alerts. It is installed,
broken and restored on clean machines every night. See
[self-hosting](apps/docs/content/docs/self-hosting.mdx).

<details>
<summary><strong>Tests, checks and the demo film</strong></summary>

```bash
pnpm demo                  # the platform on the public testnet, with one command
pnpm build && pnpm check   # lint, module boundaries, unused code, types, unit tests
pnpm contracts:test        # the smart contract
pnpm test:integration      # against a throw-away PostgreSQL (needs Docker)
pnpm test:e2e              # in a browser, sign-up to credited deposit (needs pnpm dev:infra)
pnpm test:reliability      # the RPC and the database fail in every way we could list (long)
pnpm test:performance      # speed with a large database (3 minutes)
pnpm demo:film             # films the demo above and takes the screenshots (needs pnpm dev:infra, ffmpeg)
```

The first experiment, which proved the idea on the public testnet, is in
[`spikes/p0-protocol-proof`](spikes/p0-protocol-proof/README.md), with its [report](docs/research/p0-report.md).

</details>

## API and SDK

```ts
import { Centrava } from "@centrava/sdk";

const centrava = new Centrava({ apiKey: process.env.CENTRAVA_API_KEY!, baseUrl: "http://localhost:4000" });

const customer = await centrava.customers.create({ external_ref: "user_8842" });
const address = await centrava.depositAddresses.create({ customer: customer.id, destination: "dst_…" });
console.log(address.address); // W…: show this to your customer

for await (const deposit of centrava.deposits.list({ customer: customer.id, status: "credited" })) {
  console.log(deposit.amount_formatted, deposit.asset.symbol);
}
```

And on your server, hear about every deposit:

```ts
import { verifyWebhook } from "@centrava/sdk/webhooks";

app.post("/webhooks/centrava", express.raw({ type: "application/json" }), async (req, res) => {
  const event = verifyWebhook({ payload: req.body, headers: req.headers, secret: process.env.CENTRAVA_WEBHOOK_SECRET! });
  await saveOnce(event.id, event); // the same event can arrive twice
  res.sendStatus(204);
});
```

The [SDK](packages/sdk/README.md) retries safely, pages through lists and calculates money exactly. It is not on
npm yet. A complete small shop that uses it: [`examples/merchant-node`](examples/merchant-node/README.md). Without
the SDK, use the [REST API](docs/api/api-guidelines.md) from any language.

## Security

- **No custody.** Centrava never holds a key that can move funds.
- **No rounding.** Amounts are whole numbers in the database and strings in the API, never floating point.
- **Separate organizations.** Every query runs under PostgreSQL row-level security. Another organization's ID
  answers 404.
- **Careful with secrets.** API keys are shown once and stored as a hash, webhook secrets are encrypted, and logs
  leave out secrets, email addresses and query values.
- **Safe webhooks.** Signed, and never sent to internal network addresses.
- **Accounts.** Two-factor sign-in, five roles, and an audit log that cannot be changed.

We reviewed the code twice against OWASP ASVS 5.0 level 2 and wrote down what we found and fixed:
[review](docs/security/asvs-l2-review.md) · [threat model](docs/security/threat-model.md) ·
[security architecture](docs/security/security-architecture.md). This is our own work, **not an independent audit**.

**Found a weakness?** Please do not open a public issue; [SECURITY.md](SECURITY.md) says how to report it.

## Roadmap

| | Step | Status |
|---|---|---|
| P0 | Prove the idea on the public testnet | ✅ [Report](docs/research/p0-report.md) |
| P1 to P3 | Foundation, ledger, database, Stellar layer, vault contract | ✅ |
| P4 to P6 | Indexer, API, webhooks | ✅ |
| P7 to P8 | Dashboard, reconciliation, exceptions | ✅ |
| P9 | SDK, documentation, example shop | ✅ |
| P10 | Hardening and the first testnet release | **Now:** tests, security review, self-hosting and monitoring are done. The website is online. Next: hosting the whole application on testnet, then release 0.1.0 |
| P11 | Older `M…` addresses and memos (for deposits from exchanges), first pilots | Planned |
| P12 | Mainnet, after an independent audit | Planned |

### What is not finished

**Nothing in the demo is mocked:** the payments, the ledger, the webhooks and the reconciliation are real. The numbers
on the public website are an example, and it says so. Still missing or limited:

- **Testnet only,** and not audited.
- **Only the [website](https://soumen0818.github.io/CENTRAVA/) is online.** Sign-up and the dashboard need the backend, which is not hosted yet: use
  [`pnpm demo`](#how-to-run).
- **Payments must go to a `W…` address.** This kind of address is weeks old, and many wallets and exchanges cannot pay it
  yet. Support for the older `M…` addresses and memos is built in the library, but not switched on (P11).
- **An unmatched deposit** can be investigated and explained, but not yet assigned to a customer.
- **The SDK is not on npm.** It works from this repository.
- **Safari** is tested only through its engine, not on a real Mac or iPhone.

Centrava is young: the [first commit](https://github.com/soumen0818/CENTRAVA/commit/bf1a77b) is from 16 December 2026.

Every task with its acceptance criteria: [implementation plan](docs/plan/implementation-plan.md).

## Repository

```
.
├── apps/
│   ├── api/               ← public REST API (NestJS), port 4000
│   ├── indexer/           ← reads Stellar events, attributes deposits (NestJS), port 4100
│   ├── worker/            ← background jobs: webhooks, reconciliation (NestJS), port 4200
│   ├── web/               ← dashboard and public website (Next.js), port 3000
│   └── docs/              ← documentation (Next.js), port 3001, shown at `/docs` of the website
├── packages/
│   ├── core/              ← shared foundations: environment validation, later IDs and money
│   ├── observability/     ← logging, request IDs, metrics, tracing
│   ├── config/            ← shared TypeScript and Vitest settings
│   ├── db/                ← database schema, migrations, row-level security, queries
│   ├── ledger/            ← double-entry domain and reconciliation math (no I/O)
│   ├── stellar/           ← Stellar codec, routing strategies, event decoders, chain sources
│   ├── schemas/           ← API contracts (Zod) → openapi.json
│   ├── sdk/               ← TypeScript SDK (client, retries, paging, webhook verification)
│   └── ui/                ← design tokens, Tailwind theme, React components for the dashboard
├── examples/
│   └── merchant-node/     ← example shop (Express): addresses, balances, signed webhooks
├── contracts/
│   └── centrava-vault/    ← Soroban vault template (Rust), testnet only and unaudited
├── infra/                 ← Dockerfiles and the local Docker Compose stack
├── scripts/               ← repository scripts (e.g. env:init)
├── spikes/
│   └── p0-protocol-proof/ ← Phase 0 experiment: scripts, test contracts, recorded testnet data
├── docs/                  ← product, architecture, design, security, plan, decisions
├── .github/               ← CI workflows, issue and PR templates, CODEOWNERS
├── CONTRIBUTING.md · CODE_OF_CONDUCT.md · SECURITY.md
└── CLAUDE.md              ← rules for the AI coding agent working on this repo
```

Each app, package and example has its own README. Folder by folder:
[repository structure](docs/engineering/repository-structure.md).

## Documentation

| You are | Start here |
|---|---|
| **Curious** | [Vision](docs/product/vision.md) → [Architecture overview](docs/architecture/overview.md) → [Glossary](docs/product/glossary.md) |
| **Building with Centrava** | [Quick start](apps/docs/content/docs/quick-start.mdx) → [API guidelines](docs/api/api-guidelines.md) → [Webhooks](docs/architecture/webhooks.md) → [SDK](packages/sdk/README.md) |
| **Working on Centrava** | [Local development](docs/engineering/local-development.md) → [Coding standards](docs/engineering/coding-standards.md) → [Testing strategy](docs/engineering/testing-strategy.md) |
| **Reviewing security** | [Threat model](docs/security/threat-model.md) → [Security architecture](docs/security/security-architecture.md) → [Vault contract](docs/architecture/vault-contract.md) |
| **Checking our claims** | [MVP acceptance](docs/product/mvp-acceptance.md) → [Verification log](docs/research/verification-log.md) → [Testnet deployment](docs/research/testnet-deployment.md) |

<details>
<summary><strong>Full documentation map</strong></summary>

```
docs/
├── media/                             ← the demo film and the pictures of this page
├── discussion/
│   └── spec-review.md                 ← how the original research was corrected, and why
├── product/
│   ├── vision.md                      ← why Centrava exists, who it is for, how it is different
│   ├── prd-mvp.md                     ← MVP requirements, user stories, acceptance criteria
│   ├── mvp-acceptance.md              ← every MVP promise with its evidence, and the demo
│   └── glossary.md                    ← every domain term, defined once
├── architecture/
│   ├── overview.md                    ← system context, processes, trust boundaries, data flow
│   ├── stellar-integration.md         ← CAP-84 / CAP-67, addresses, events, RPC, SDK 17 notes
│   ├── indexer-and-processing.md      ← ingest pipeline, cursors, idempotency, replay, backfill
│   ├── ledger-and-reconciliation.md   ← double-entry ledger, account model, reconciliation math
│   ├── data-model.md                  ← PostgreSQL schema (tables, keys, constraints, RLS)
│   ├── vault-contract.md              ← Soroban vault design and security
│   └── webhooks.md                    ← event catalogue, signing, retries, SSRF protection
├── api/
│   ├── api-guidelines.md              ← REST conventions: IDs, errors, pagination, idempotency
│   ├── api-reference-draft.md         ← resources and payloads (pre-OpenAPI draft)
│   └── sdk.md                         ← TypeScript SDK design
├── design/
│   ├── ux-and-information-architecture.md ← navigation, flows, page specs, UI states
│   ├── design-system.md               ← tokens (WCAG-checked), typography, components
│   └── brand.md                       ← name, voice, logo and its files, trademark checklist
├── security/
│   ├── threat-model.md                ← STRIDE threat model and mitigations
│   └── security-architecture.md       ← authentication, RBAC, API keys, secrets, audit
├── engineering/
│   ├── tech-stack.md                  ← every technology, pinned version, and why
│   ├── repository-structure.md        ← monorepo layout and module boundaries
│   ├── coding-standards.md            ← conventions for TypeScript, Rust, SQL, git, reviews
│   ├── testing-strategy.md            ← test pyramid, tools, required test suites
│   ├── local-development.md           ← developer environment setup
│   └── open-source-governance.md      ← license, contribution, security policy, releases
├── operations/
│   ├── environments-and-deployment.md ← testnet / mainnet, hosting, CI/CD, secrets
│   └── observability-and-runbooks.md  ← logs, metrics, alerts, incident runbooks
├── decisions/                         ← Architecture Decision Records; index.md = list + template
├── plan/
│   ├── implementation-plan.md         ← phases, task IDs, acceptance criteria
│   └── agent-playbook.md              ← how the AI agent executes tasks safely
├── learning/
│   └── concepts-explained.md          ← plain-language explanations of every concept used
└── research/
    ├── verification-log.md            ← what was verified, from which source, on which date
    ├── testnet-deployment.md          ← the vault on the public testnet, with every transaction
    └── p0-report.md                   ← Phase 0 testnet proof: results, surprises, GO/NO-GO
```

</details>

## Contributing

Issues, ideas, documentation and code are welcome: [CONTRIBUTING.md](CONTRIBUTING.md) says how we work, and
everyone follows the [Code of Conduct](CODE_OF_CONDUCT.md). Commits follow
[Conventional Commits](https://www.conventionalcommits.org/) and are signed off (`git commit -s`).

Questions: centrava08@gmail.com

## License

| What | License |
|---|---|
| Apps (`apps/*`) and internal packages | [AGPL-3.0-only](LICENSE) |
| `packages/core`, `packages/sdk`, `packages/stellar`, `contracts/` | [Apache-2.0](packages/stellar/LICENSE) |
| Documentation (`docs/`) | [CC BY 4.0](docs/LICENSE) |

Build the SDK, the Stellar helpers and the vault into anything, closed products included. If you run a changed
Centrava platform as a service, share your changes. Why: [ADR-0013](docs/decisions/0013-licensing.md).
