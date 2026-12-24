// @centrava/stellar/testing: test doubles for code that reads the chain. Test code only.
export {
  FAKE_RETENTION_LEDGERS,
  FAKE_SCAN_WINDOW_LEDGERS,
  FakeBalanceReader,
  FakeChain,
  type FakeChainOptions,
  FakeChainSource,
  type FakeFailure,
  type FakeTransferOptions,
  fakeLedgerCloseTime,
  fakeTransferEvent,
} from "./fake-chain.js";
