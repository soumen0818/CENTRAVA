// @centrava/stellar: Stellar network configuration, address codec (strkey), routing strategies, event decoders and
// chain sources. Built up during Phase 3 (docs/plan/implementation-plan.md).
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
  verifyNetwork,
} from "./network.js";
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
