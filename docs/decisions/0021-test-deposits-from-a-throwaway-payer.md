# ADR-0021: Test deposits are paid by a throwaway account the API makes

- **Status:** Accepted (P9-T04, 2026-12-25)
- **Date:** 2026-12-25

## Context
To see a first deposit, a new user had to install the Stellar CLI and run three commands. The PRD (FR-DEV-8) asks
for a "Send test deposit" button. A payment needs somebody's signature, and ADR-0003 says that Centrava never holds
keys that can move funds. That rule protects the business's money and must stay exactly true.

## Decision
- `POST /v1/deposit-addresses/{id}/test-deposit` makes a **new key for each payment**, has friendbot (the test
  networks' free faucet) fund it, pays 1 XLM to the address, and forgets the key. The key exists only in the
  memory of that request: it is never returned, stored or logged.
- **Testnet and the local network only.** Mainnet is refused by the API service and again by
  `sendTestPayment` in `@centrava/stellar`, before anything is called.
- It is a real payment. Nothing is written to our database: the indexer finds the payment like any other, so the
  button proves the whole path. For the same reason it is not audited.
- It is paid in XLM only, matched by the token's derived contract, because friendbot gives out nothing else.
- One at a time per organization and five per API process, so nobody can use friendbot up for everyone.
- No `Idempotency-Key`: a request with one runs in a database transaction, which would stay open for the 5 to 25
  seconds a payment takes. A repeated call costs only play money.

ADR-0003 is unchanged: the payer holds free test XLM that never belonged to anyone, and has no rights on any vault.

## Consequences
- From an address to a credited deposit takes one click, about 5 seconds locally and 15 on the public testnet.
- On the public testnet the API calls `friendbot.stellar.org`. It sends only the new account's address. An
  installation without internet access gets a clear message, and the commands remain as the other way.
- Friendbot limits requests by address, so a busy shared installation may have to wait.

## Alternatives considered
- **Pay from the browser.** The Stellar SDK would add a lot of code to the dashboard for a testnet button, the
  dashboard may not import the Stellar package, and the RPC server is often not reachable from a browser.
- **One funded test account kept by Centrava.** Faster, but a stored key that needs protection, refilling, and
  payments one after another because of sequence numbers.
- **A simulated deposit.** Rejected: it would add ledger entries for money that never arrived.
