// @centrava/stellar: Stellar network configuration, address codec (strkey), routing strategies, event decoders and
// chain sources. Built up during Phase 3 (docs/plan/implementation-plan.md).

// Errors and results this package returns, for code outside the monorepo (inside it, the same
// classes come from @centrava/core).
export {
  DOMAIN_ERROR_CODES,
  DomainError,
  type DomainErrorCode,
  type ErrorDetails,
  err,
  isDomainError,
  ok,
  type Result,
} from "@centrava/core";
export {
  type ClassicAsset,
  type ContractExecutable,
  type ContractExecutableKind,
  classicAsset,
  contractExecutable,
  contractExecutableKind,
  deriveSacContractId,
  isNativeLookalike,
  type LedgerEntriesClient,
  nativeAsset,
  parseSep11Asset,
  type SacMismatch,
  sep11String,
  verifySacContractId,
} from "./assets/stellar-asset-contract.js";
export {
  type CursorPosition,
  compareCursors,
  endOfLedgerCursor,
  isCursor,
  parseCursor,
} from "./chain/cursor.js";
export {
  ChainSourceError,
  type ChainSourceErrorDetails,
  type ChainSourceErrorKind,
  classifyRpcError,
  isChainSourceError,
} from "./chain/errors.js";
export {
  addressTopic,
  destinationFilter,
  type EventFilter,
  eventMatchesFilter,
  filterProblem,
  groupDestinations,
  MAX_CONTRACT_IDS_PER_FILTER,
  MAX_FILTERS_PER_REQUEST,
  MAX_SEGMENTS_PER_PATTERN,
  MAX_TOPIC_PATTERNS_PER_FILTER,
} from "./chain/filters.js";
export { backoffDelay, type RetryOptions, withRetry } from "./chain/retry.js";
export {
  type BalanceRequest,
  type BalanceRpcEndpoint,
  type ChainBalance,
  type ChainBalanceReader,
  createRpcBalanceReader,
  RpcBalanceReader,
  type SimulationRpcClient,
} from "./chain/rpc-balance-reader.js";
export {
  type ChainHealth,
  type ChainSource,
  createRpcEventSource,
  type EventPage,
  type EventsRpcClient,
  type FetchEventsRequest,
  MAX_EVENTS_PER_PAGE,
  type RpcEndpoint,
  RpcEventSource,
} from "./chain/rpc-event-source.js";
export {
  CURRENT_DECODER_VERSION,
  DECODER_VERSIONS,
  decodeEvent,
  type RpcRawEvent,
  rawChainEventFromRpc,
} from "./events/decode-event.js";
export type {
  DecodedTokenEvent,
  DecodeErrorReason,
  DecodeResult,
  RawChainEvent,
  Routing,
  SkipReason,
  TokenEventKind,
} from "./events/decoded-event.js";
export {
  createRpcClient,
  DEFAULT_RETENTION_ALERT_THRESHOLD_LEDGERS,
  DEFAULT_RPC_URLS,
  MIN_PROTOCOL_VERSION,
  NetworkCheckError,
  type NetworkCheckFailure,
  type NetworkCheckResult,
  type NetworkConfig,
  type NetworkInfoClient,
  networkConfig,
  type RpcCheckResult,
  rpcOrigin,
  STELLAR_NETWORKS,
  STELLAR_PASSPHRASES,
  type StellarNetwork,
  verifyNetwork,
} from "./network.js";
export {
  type AllocateOptions,
  allocateRoutingId,
  assertRoutingId,
  isRoutingId,
  type RandomSource,
  ROUTING_ID_MAX,
  ROUTING_ID_MIN,
  type RoutingIdAttempt,
  randomRoutingId,
  secureRandom,
} from "./routing/routing-id.js";
export {
  availableStrategies,
  type DestinationKind,
  type EncodedDepositAddress,
  memoIdStrategy,
  muxedAccountStrategy,
  muxedContractStrategy,
  ROUTING_STRATEGY_IDS,
  type RoutingDestination,
  type RoutingStrategy,
  type RoutingStrategyId,
  routingStrategy,
} from "./routing/strategy.js";
export {
  type AddressErrorReason,
  type AddressKind,
  addressKind,
  assertU64,
  baseAddress,
  decodeMuxedAccount,
  decodeMuxedContract,
  encodeMuxedAccount,
  encodeMuxedContract,
  type ParsedAddress,
  parseAddress,
  parseU64,
  U64_MAX,
} from "./strkey/muxed-address.js";
export {
  sendTestPayment,
  type TestPayment,
  TestPaymentError,
  type TestPaymentFailure,
  type TestPaymentReceipt,
  testPaymentAssetContract,
} from "./testnet/test-payment.js";
