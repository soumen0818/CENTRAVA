// Runs inside an empty project where only the packed tarball is installed (scripts/pack-publish.sh).
// Golden values come from the package's own tests (SEP-23, P0 testnet fixtures).
import assert from "node:assert/strict";
import {
  DomainError,
  decodeEvent,
  decodeMuxedContract,
  deriveSacContractId,
  destinationFilter,
  encodeMuxedContract,
  isDomainError,
  muxedContractStrategy,
  nativeAsset,
  parseCursor,
  ROUTING_ID_MAX,
  STELLAR_PASSPHRASES,
} from "@centrava/stellar";
import { FakeChain, FakeChainSource, fakeTransferEvent } from "@centrava/stellar/testing";

const VAULT = "CBUXN53FQBBVWURDW7A6CS5ZM4664IHN3OLXMF2VEL2TSWGFQUMFJ23S";
const SENDER = "GB57QKWQUO753NJM5C2LBCAHOKMGFEYM2PRG6OILGNG6G63SQKS4OU6Y";

// W codec: the address a real testnet payment was sent to in P0.
const w = encodeMuxedContract(VAULT, 1001n);
assert.equal(w, "WBUXN53FQBBVWURDW7A6CS5ZM4664IHN3OLXMF2VEL2TSWGFQUMFIAAAAAAAAAAD5GO4A");
assert.deepEqual(decodeMuxedContract(w), { contractId: VAULT, id: 1001n });
assert.equal(
  muxedContractStrategy.encode({ kind: "vault_contract", address: VAULT }, ROUTING_ID_MAX).routingId,
  ROUTING_ID_MAX,
);

// Fake-token defence: testnet XLM's Stellar Asset Contract.
assert.equal(
  deriveSacContractId(nativeAsset(), STELLAR_PASSPHRASES.testnet),
  "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
);

// Errors are recognisable through the package's own exports.
assert.throws(
  () => encodeMuxedContract(SENDER, 1n),
  (error) => error instanceof DomainError && isDomainError(error, "validation_failed"),
);

// Cursors and the fake chain from the /testing entry point, end to end through the decoder.
assert.deepEqual(parseCursor("0000042979737731071-4294967295"), {
  ledger: 10006,
  ledgerComplete: true,
  nextLedger: 10007,
});
const chain = new FakeChain({ latestLedger: 100 }).addEvents(
  fakeTransferEvent({
    ledger: 50,
    contractId: deriveSacContractId(nativeAsset(), STELLAR_PASSPHRASES.local),
    from: SENDER,
    to: VAULT,
    amount: 5n,
    routingId: 1001n,
    sep11Asset: "native",
  }),
);
const page = await new FakeChainSource(chain).fetchEvents({
  filters: [destinationFilter(VAULT)],
  limit: 10,
  startLedger: 1,
});
assert.equal(page.caughtUp, true);
const decoded = decodeEvent(page.events[0]);
assert.equal(decoded.status, "ok");
assert.deepEqual(decoded.event.routing, { kind: "u64", value: 1001n });
assert.equal(decoded.event.amount, 5n);

console.log(`smoke: ok (node ${process.version})`);
