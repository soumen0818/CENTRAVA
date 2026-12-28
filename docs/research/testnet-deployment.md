# Vault on the public Stellar testnet

**Date:** 2026-12-28 · **Network:** Stellar testnet (`Test SDF Network ; September 2015`) · **Status:** verified

The published vault contract, deployed with our own deploy script, and one full story on it:
three customers pay, one payment has no customer, one token is fake, the business withdraws, and
a pause stops withdrawals. Anyone can check every line in a public explorer.

> [!NOTE]
> Testnet money is play money, and Stellar **resets the testnet** from time to time. After a reset
> these links stop working; run the steps in §4 to make new ones. The keys were made for this test
> only and thrown away. The contract has not been audited.

## 1. Contract

| | |
|---|---|
| **Vault** | [`CBR2UPRHU5NAOYNSJGY32MC5TRKCOGDN26I6ZN2ZYF77EMV7DWFJYHOW`](https://stellar.expert/explorer/testnet/contract/CBR2UPRHU5NAOYNSJGY32MC5TRKCOGDN26I6ZN2ZYF77EMV7DWFJYHOW) |
| **Wasm SHA-256** | `9389174dc787fd2a0a0f88ec2f7795bb3a2488fc6c040474a80db61a2b6b2daf`, the [published hash](../../contracts/centrava-vault/centrava_vault.wasm.sha256) |
| **Accepted token** | XLM: [`CDLZ…CYSC`](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC) |
| **Fake token** | "USDC" of the attacker: [`CCS6…KFQH`](https://stellar.expert/explorer/testnet/contract/CCS62ZZA7EFHB6MQPI6QPF7UG35C3UFRAFQN6ANRXTNAZV4AFA3SKFQH) |

## 2. Transactions

| Ledger | Transaction | What happened | Look for |
|---|---|---|---|
| 6483783 | [`06cb9b26…c95386`](https://stellar.expert/explorer/testnet/tx/06cb9b2669152f52b4967b94b706af0d5d462d8301a7e01a7bea62ad1cc95386) | Deploy the vault | constructor sets the admin |
| 6483785 | [`3d81265a…4da526`](https://stellar.expert/explorer/testnet/tx/3d81265abfa8eae1c8dff59a68995fe9f207aa3e54ef9b03b53b9d65f84da526) | `set_token_allowed` | XLM may be withdrawn |
| 6483787 | [`3d8091df…388378`](https://stellar.expert/explorer/testnet/tx/3d8091dfce43f2bbd016c04635480d0fe9c25a66c805aa0d2d0706dc6d388378) | `grant_role(Operator)` | this key may withdraw |
| 6483789 | [`e4ed609a…18a75a`](https://stellar.expert/explorer/testnet/tx/e4ed609a46f300f7f696ad4b6ba0c15e0851f423e14e4341602b70773318a75a) | `grant_role(Pauser)` | this key may pause |
| 6483794 | [`57266f0b…0318ab`](https://stellar.expert/explorer/testnet/tx/57266f0b2df327fdbeb47ef81d1666660431c51db5236106024a4120c40318ab) | Customer 1 pays 125 XLM | event carries `to_muxed_id` 7771234567890123456 |
| 6483795 | [`a9d0b575…b0bbaa`](https://stellar.expert/explorer/testnet/tx/a9d0b575b45a07266f563b096ca4b35cc33e174ce01efebba84d575ea4b0bbaa) | Customer 2 pays 480 XLM | event carries `to_muxed_id` 1102938475610293847 |
| 6483797 | [`a90b33b0…435cce`](https://stellar.expert/explorer/testnet/tx/a90b33b0d288dc7e018baf4414fc2b2ea629e40a6e402001936f2ecd2f435cce) | Customer 3 pays 42.8 XLM | event carries `to_muxed_id` 5640192837465019283 |
| 6483799 | [`15df534a…2bf812`](https://stellar.expert/explorer/testnet/tx/15df534ab38e7c5dc02f72f02a18f08f16ef6f723e9fe5d860ab670bb72bf812) | Somebody pays 7 XLM to a number of no customer | `to_muxed_id` 4242424242: an unmatched deposit |
| 6483803 | [`fad1c0d7…70cb8b`](https://stellar.expert/explorer/testnet/tx/fad1c0d7c894334705da513e2d237a835901b2f22fc72d04ccaf4f61df70cb8b) | An attacker sends 50,000 fake "USDC" to customer 1 | the event comes from another contract than the real USDC |
| 6483805 | [`f18f01bd…be7ce6`](https://stellar.expert/explorer/testnet/tx/f18f01bdf7fd1744d8ca5c42e6f2675be1692171c728775be66b6c2b80be7ce6) | `withdraw` 150 XLM | signed by the operator key of the business |
| 6483807 | [`fecc3603…61b87a`](https://stellar.expert/explorer/testnet/tx/fecc360336ffaff64b73fb4ff4041e6102481f4faf0530f4f9ec9eff4761b87a) | `pause` | the next `withdraw` was refused: error 2, `Paused` |
| 6483809 | [`e36b293b…73fa55`](https://stellar.expert/explorer/testnet/tx/e36b293b97f63dddd0f2f3c5fb26d252f064e290b5c1dd322d173310e973fa55) | `unpause` | only the admin can |

All twelve were read back from Horizon and from the Stellar RPC: each one succeeded, and the
customer number stands in the event of each payment.

## 3. The books

125 + 480 + 42.8 + 7 − 150 = **504.8 XLM**. The vault's own `balance` answers `5048000000`
stroops: exactly the same. This sum is what Centrava's reconciliation compares.

| Customer number | Deposit address |
|---|---|
| 7771234567890123456 | `WBR2UPRHU5NAOYNSJGY32MC5TRKCOGDN26I6ZN2ZYF77EMV7DWFJY26Y7CVG2U52YBIMQ` |
| 1102938475610293847 | `WBR2UPRHU5NAOYNSJGY32MC5TRKCOGDN26I6ZN2ZYF77EMV7DWFJYD2ONSZS7XGGK72DS` |
| 5640192837465019283 | `WBR2UPRHU5NAOYNSJGY32MC5TRKCOGDN26I6ZN2ZYF77EMV7DWFJYTSF7WAK3TQTSOU4I` |

**Read by Centrava itself.** Later the same day, a fresh clone started with `pnpm demo` watched this vault on the public
testnet, and its "Send test deposit" paid a new customer 1 XLM: transaction
[`f388a77c…ba0cd0`](https://stellar.expert/explorer/testnet/tx/f388a77caa1c3740f6fa29db193f4e0b5422f7de3bd0c86928b6b4c57cba0cd0),
ledger 6484797, booked 2.6 s after the ledger closed. A reconciliation then named what the vault had held before: exactly
506.8 XLM (504.8, and 2 from two earlier trials). Everybody can use this vault for a demo, so its balance grows.

These transactions show the contract and the addresses. That Centrava reads the public
testnet and credits such payments is a separate measurement: 122 payments, half of them credited
within 1.7 s and 95 of 100 within 2.8 s of the ledger closing ([verification log](verification-log.md), V99).

**Fees paid,** in XLM, read from Horizon: deploying the vault 0.0117363, the first payment into it 0.0147540 (it creates the
vault's balance entry), each later payment to a W address 0.0006461, the withdrawal 0.0008025.

## 4. Do it yourself

```bash
pnpm build && pnpm contracts:build      # the contract; its hash must equal the published one
stellar keys generate my-admin --fund --network testnet
stellar keys generate my-operator --fund --network testnet
pnpm stellar:deploy-vault --network testnet --source my-admin --allow-asset native \
  --operator "$(stellar keys address my-operator)"

# pay a customer's W… address (take it from the dashboard or the API), 125 XLM in stroops
stellar contract invoke --network testnet --source-account my-operator \
  --id CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC \
  -- transfer --from "$(stellar keys address my-operator)" --to W… --amount 1250000000
```
